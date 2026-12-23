#!/usr/bin/env node
// End-to-end smoke test for Lolobase using a temporary dev server and lolobase_test.
// Re-runnable: truncates test DB before, seeds through bootstrap, cleans up, then
// resets the test DB back to the seeded baseline (via phase1-live spec).
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'devalue';
import pg from 'pg';

const { Pool } = pg;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const pnpmCommand = isWindows ? 'pnpm.cmd' : 'pnpm';

try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  // Allow DATABASE_URL from the caller environment.
}

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error('SMOKE_FAIL: DATABASE_URL is required (use lolobase_test).');
  process.exit(1);
}
const dbName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\/+/, ''));
if (!/test/i.test(dbName)) {
  console.error(`SMOKE_FAIL: refusing to run smoke tests against non-test database "${dbName}".`);
  process.exit(1);
}

const checks = [];
let authCookie = '';
let lastAuthCookieHeader = '';
let ragHandoffReferenceId = '';
let serverProcess = null;
let serverLogs = '';
let assetsDir = '';
let krokiServer = null;
let providerServer = null;

function smokeEmbedding(text) {
  const vector = new Array(1536).fill(0);
  const lower = String(text || '').toLowerCase();
  let index = 2;
  if (
    lower.includes('edited by smoke-test') ||
    lower.includes('what did smoke-test edit') ||
    lower.includes('smoke-test edit')
  ) {
    index = 0;
  } else if (lower.includes('api')) {
    index = 1;
  }
  vector[index] = 1;
  return vector;
}

function startFakeProviderServer() {
  const server = http.createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) request.destroy();
    });
    request.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      if ((request.url || '').startsWith('/v1/embeddings')) {
        const inputs = Array.isArray(body.input) ? body.input : [body.input];
        const data = inputs.map((item, index) => ({
          index,
          embedding: smokeEmbedding(item)
        }));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data }));
        return;
      }
      if ((request.url || '').startsWith('/v1/chat/completions')) {
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const userText = messages.map((item) => String(item?.content || '')).join('\n').toLowerCase();
        const content = userText.includes('unanswered-smoke')
          ? 'INSUFFICIENT_CONTEXT'
          : 'The smoke page was edited by smoke-test [1].';
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { content } }] }));
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  return server;
}

function log(message) {
  console.log(`[smoke] ${message}`);
}

function pass(name) {
  checks.push({ name, ok: true });
  log(`PASS ${name}`);
}

function fail(name, error) {
  const message = error instanceof Error ? error.message : String(error);
  checks.push({ name, ok: false, error: message });
  log(`FAIL ${name}: ${message}`);
}

async function check(name, fn) {
  try {
    await fn();
    pass(name);
  } catch (error) {
    fail(name, error);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function maintenanceDatabaseUrl() {
  // Runtime app role is non-superuser with RLS and TRUNCATE revoked in
  // separated-role deployments; smoke fixtures/reset run on the migration/admin
  // connection (single-role local setup falls back to DATABASE_URL).
  return (
    process.env.MIGRATION_DATABASE_URL?.trim() ||
    process.env.ADMIN_DATABASE_URL?.trim() ||
    databaseUrl
  );
}

async function truncatePublicTables() {
  const pool = new Pool({ connectionString: maintenanceDatabaseUrl() });
  try {
    const tables = await pool.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
    );
    if (tables.rows.length > 0) {
      const quoted = tables.rows
        .map((row) => `"public"."${String(row.tablename).replaceAll('"', '""')}"`)
        .join(', ');
      await pool.query(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
    }
  } finally {
    await pool.end();
  }
}

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForServer(baseUrl, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverProcess && serverProcess.exitCode !== null) {
      throw new Error(`Dev server exited early with code ${serverProcess.exitCode}\n${serverLogs}`);
    }
    try {
      const response = await fetch(`${baseUrl}/_auth?mode=signup`);
      if (response.status === 200) return;
    } catch {
      // Server not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for dev server\n${serverLogs}`);
}

function stopServer() {
  if (!serverProcess) return;
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(serverProcess.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    serverProcess.kill('SIGTERM');
  }
  serverProcess = null;
}

function runCommandAsync(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function updateCookieFromResponse(response) {
  const cookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);
  for (const raw of cookies) {
    const first = raw.split(';')[0] || '';
    if (!first.startsWith('wiki_kb_auth_token=')) continue;
    const value = first.slice('wiki_kb_auth_token='.length);
    if (!value || /max-age=0/i.test(raw)) {
      authCookie = '';
      lastAuthCookieHeader = '';
    } else {
      authCookie = first;
      lastAuthCookieHeader = raw;
    }
  }
  return cookies;
}

function encodeRemoteArg(value) {
  return Buffer.from(stringify(value), 'utf8').toString('base64url');
}

async function main() {
  await truncatePublicTables();
  assetsDir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-smoke-assets-'));
  krokiServer = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'image/svg+xml' });
    response.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40">' +
        '<style>#smoke rect{fill:#ECECFF;stroke:#9370DB;stroke-width:1px;}' +
        '#smoke text{fill:#333333;}</style>' +
        '<script>alert(1)</script>' +
        '<rect id="smoke" width="40" height="20" fill="#ECECFF" stroke="#9370DB" />' +
        '<text x="5" y="15" fill="#333333">Kroki</text></svg>'
    );
  });
  await new Promise((resolve, reject) => {
    krokiServer.once('error', reject);
    krokiServer.listen(0, '127.0.0.1', resolve);
  });
  const krokiPort = krokiServer.address().port;
  const fakeKrokiUrl = `http://127.0.0.1:${krokiPort}`;
  providerServer = startFakeProviderServer();
  await new Promise((resolve, reject) => {
    providerServer.once('error', reject);
    providerServer.listen(0, '127.0.0.1', resolve);
  });
  const providerPort = providerServer.address().port;
  const fakeProviderUrl = `http://127.0.0.1:${providerPort}`;
  const providerEnv = {
    EMBEDDING_API_URL: `${fakeProviderUrl}/v1/embeddings`,
    EMBEDDING_API_KEY: '',
    EMBEDDING_MODEL: 'smoke-embed',
    EMBEDDING_DIMENSIONS: '1536',
    READER_CHAT_API_URL: `${fakeProviderUrl}/v1/chat/completions`,
    READER_CHAT_API_KEY: 'smoke-chat-key',
    READER_CHAT_MODEL: 'smoke-chat',
    READER_MAX_QUESTION_CHARS: '500',
    READER_RAG_ENABLED: 'true'
  };
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const testWebhookSecret = 'smoke-test-webhook-secret';
  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    WIKI_ASSETS_DIR: assetsDir,
    WIKI_KROKI_URL: fakeKrokiUrl,
    ...providerEnv,
    GITHUB_WEBHOOK_SECRET: testWebhookSecret,
    GITHUB_SYNC_REPOS_JSON: JSON.stringify({
      'smoke/docs': { workspaceSlug: 'default', branches: ['main'], docsRoot: 'docs' }
    }),
    HOST: '127.0.0.1',
    PORT: String(port),
    ORIGIN: base,
    PGHOST: '127.0.0.1'
  };

  serverProcess = spawn(pnpmCommand, ['dev', '--port', String(port)], {
    cwd: ROOT,
    env,
    shell: isWindows,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  serverProcess.stdout?.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });
  serverProcess.stderr?.on('data', (chunk) => {
    serverLogs += chunk.toString();
  });

  await waitForServer(base);
  log(`Dev server ready at ${base} (database=${dbName})`);

  const remoteMaps = new Map();
  async function remoteMap(moduleName) {
    if (remoteMaps.has(moduleName)) return remoteMaps.get(moduleName);
    const source = await (
      await fetch(`${base}/src/lib/remote/${moduleName}.remote.ts`)
    ).text();
    const map = {};
    for (const match of source.matchAll(
      /export const (\w+) = __remote\.(command|query)\('([^']+)'\)/g
    )) {
      map[match[1]] = { id: match[3], kind: match[2] };
    }
    if (Object.keys(map).length === 0) {
      throw new Error(`Could not discover remote IDs for ${moduleName}.remote.ts`);
    }
    remoteMaps.set(moduleName, map);
    return map;
  }

  async function callRemote(moduleName, exportName, arg) {
    const map = await remoteMap(moduleName);
    const entry = map[exportName];
    if (!entry) throw new Error(`Remote export not found: ${moduleName}/${exportName}`);
    const url = `${base}/_app/remote/${entry.id}`;
    const headers = {
      'x-sveltekit-pathname': '/_auth',
      'x-sveltekit-search': ''
    };
    if (authCookie) headers.Cookie = authCookie;
    let response;
    if (entry.kind === 'command') {
      headers['Content-Type'] = 'application/json';
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ payload: encodeRemoteArg(arg), refreshes: [] })
      });
    } else {
      response = await fetch(`${url}?payload=${encodeRemoteArg(arg)}`, {
        method: 'GET',
        headers
      });
    }
    updateCookieFromResponse(response);
    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(`${moduleName}/${exportName} HTTP ${response.status}: ${rawText.slice(0, 300)}`);
    }
    const json = JSON.parse(rawText);
    if (json.type === 'error') {
      throw new Error(`${moduleName}/${exportName} error: ${JSON.stringify(json.error)}`);
    }
    const decoded = parse(json.data);
    return decoded?._;
  }

  async function get(pathname, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.cookie !== false && authCookie) headers.Cookie = authCookie;
    return await fetch(`${base}${pathname}`, {
      method: options.method || 'GET',
      headers,
      body: options.body,
      redirect: options.redirect || 'manual'
    });
  }

  const email = `smoke-${Date.now()}@example.com`;
  const password = 'SmokeTestPass123!';

  // 1. Auth: signup / logout / login, cookie flags, route protection.
  let signedUpUser = null;
  await check('signup/login/logout + session cookie', async () => {
    const anonHome = await fetch(`${base}/`, { redirect: 'manual' });
    assert(anonHome.status === 303, `anonymous / expected 303, got ${anonHome.status}`);
    const signupResponse = await callRemote('auth', 'signUpCommand', {
      name: 'Smoke Admin',
      email,
      password
    });
    signedUpUser = signupResponse;
    assert(signedUpUser?.email === email, 'signup did not return user');
    assert(authCookie.startsWith('wiki_kb_auth_token='), 'signup did not set auth cookie');
    assert(/HttpOnly/i.test(lastAuthCookieHeader), 'auth cookie must be HttpOnly');
    const homeAuthed = await get('/home');
    assert(homeAuthed.status === 200, `authenticated /home expected 200, got ${homeAuthed.status}`);

    await callRemote('auth', 'signOutUserCommand', undefined);
    assert(!authCookie, 'signout did not clear auth cookie');
    const homeAfterSignOut = await get('/home', { cookie: false });
    assert(
      homeAfterSignOut.status === 303,
      `signed-out /home expected 303, got ${homeAfterSignOut.status}`
    );

    const signInUser = await callRemote('auth', 'signInCommand', { email, password });
    assert(signInUser?.email === email, 'login did not return user');
    assert(authCookie.startsWith('wiki_kb_auth_token='), 'login did not set auth cookie');
    assert(/HttpOnly/i.test(lastAuthCookieHeader), 'login auth cookie must be HttpOnly');
    const homeAgain = await get('/home');
    assert(homeAgain.status === 200, `re-login /home expected 200, got ${homeAgain.status}`);
    assert(signedUpUser.role === 'admin', `first user expected admin, got ${signedUpUser.role}`);
  });

  // 2. Page create + edit.
  await check('create/edit page', async () => {
    const created = await callRemote('pages', 'createPageCommand', {
      path: 'smoke/postgresql',
      title: 'Smoke PostgreSQL',
      description: 'Smoke test page',
      icon: '',
      content: '# Smoke\n\nCreated by smoke-test.',
      tags: ['smoke', 'postgres'],
      publishState: 'published',
      reason: 'Smoke create'
    });
    assert(created?.path === 'smoke/postgresql', 'createPage did not return expected path');
    assert(created?.versionCount === 1, `expected versionCount 1, got ${created?.versionCount}`);

    const updated = await callRemote('pages', 'updatePageCommand', {
      currentPath: 'smoke/postgresql',
      path: 'smoke/postgresql',
      title: 'Smoke PostgreSQL Updated',
      description: 'Edited by smoke test',
      icon: '',
      content: '# Smoke Updated\n\nEdited by smoke-test.',
      tags: ['smoke'],
      publishState: 'published',
      reason: 'Smoke edit'
    });
    assert(updated?.title === 'Smoke PostgreSQL Updated', 'updatePage did not update title');
    assert(updated?.versionCount === 2, `expected versionCount 2, got ${updated?.versionCount}`);
    const fetched = await callRemote('pages', 'fetchPageByPath', 'smoke/postgresql');
    assert(fetched?.title === 'Smoke PostgreSQL Updated', 'fetchPageByPath lost update');
  });

  // 3. Version history + diff.
  await check('version history/diff', async () => {
    const history = await callRemote('versions', 'fetchPageHistory', 'smoke/postgresql');
    const versions = history?.versions || [];
    assert(versions.length === 2, `expected 2 versions, got ${versions.length}`);
    const v1 = versions.find((v) => v.versionNumber === 1);
    const v2 = versions.find((v) => v.versionNumber === 2);
    assert(v1 && v2, 'expected version 1 and 2');
    const diff = await callRemote('versions', 'fetchVersionDiff', {
      fromVersionId: v1.id,
      toVersionId: v2.id
    });
    assert(diff, 'version diff returned empty result');
  });

  // 4. Kanban move via service-backed remote command.
  await check('kanban task move', async () => {
    const boards = await callRemote('kanban', 'fetchKanbanBoards', undefined);
    assert(Array.isArray(boards) && boards.length > 0, 'no Kanban boards returned');
    const board = boards[0];
    assert(board.columns.length >= 2, 'default board needs at least 2 columns');
    const fromColumn = board.columns[0].id;
    const toColumn = board.columns[1].id;
    const task = await callRemote('kanban', 'createKanbanTaskCommand', {
      boardId: board.id,
      columnId: fromColumn,
      title: 'Smoke Kanban Task',
      description: 'Move me',
      priority: 'medium',
      dueDate: '',
      tags: [],
      assigneeId: '',
      assigneeName: '',
      checklist: [],
      linkedPagePath: '',
      linkedNoteId: ''
    });
    assert(task?.id, 'create task returned no id');
    const moved = await callRemote('kanban', 'moveKanbanTaskCommand', {
      id: task.id,
      targetColumnId: toColumn,
      targetIndex: 0
    });
    const movedTask = (moved?.tasks || []).find((item) => item.id === task.id);
    assert(movedTask?.columnId === toColumn, 'task was not moved to target column');
  });

  // 5. Asset multipart upload + secured download headers.
  let uploadedAsset = null;
  let unreferencedAsset = null;
  const smokePngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89
  ]);
  await check('asset multipart upload/download headers', async () => {
    const pngBytes = smokePngBytes;
    const form = new FormData();
    form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'smoke.png');
    const uploadResponse = await fetch(`${base}/_api/assets`, {
      method: 'POST',
      headers: { Cookie: authCookie },
      body: form
    });
    assert(uploadResponse.status === 201, `asset upload expected 201, got ${uploadResponse.status}`);
    uploadedAsset = await uploadResponse.json();
    assert(uploadedAsset.id && uploadedAsset.mimeType === 'image/png', 'unexpected asset response');

    const unreferencedForm = new FormData();
    unreferencedForm.append('file', new Blob([pngBytes], { type: 'image/png' }), 'unreferenced.png');
    const unreferencedUpload = await fetch(`${base}/_api/assets`, {
      method: 'POST',
      headers: { Cookie: authCookie },
      body: unreferencedForm
    });
    assert(
      unreferencedUpload.status === 201,
      `unreferenced asset upload expected 201, got ${unreferencedUpload.status}`
    );
    unreferencedAsset = await unreferencedUpload.json();
    assert(unreferencedAsset.id, 'unreferenced asset response missing id');

    const download = await fetch(`${base}${uploadedAsset.url}`, {
      headers: { Cookie: authCookie }
    });
    assert(download.status === 200, `asset download expected 200, got ${download.status}`);
    assert(
      download.headers.get('content-security-policy') === "default-src 'none'; sandbox",
      'asset CSP header missing'
    );
    assert(download.headers.get('x-content-type-options') === 'nosniff', 'nosniff missing');
    assert(/^inline;/i.test(download.headers.get('content-disposition') || ''), 'safe image should inline');
    const downloaded = Buffer.from(await download.arrayBuffer());
    assert(downloaded.equals(pngBytes), 'downloaded bytes differ from upload');

    const svgForm = new FormData();
    svgForm.append(
      'file',
      new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], {
        type: 'image/svg+xml'
      }),
      'evil.svg'
    );
    const svgResponse = await fetch(`${base}/_api/assets`, {
      method: 'POST',
      headers: { Cookie: authCookie },
      body: svgForm
    });
    assert(svgResponse.status === 400, `SVG upload expected 400, got ${svgResponse.status}`);
  });

  // 6. Backup export.
  await check('backup export', async () => {
    const response = await get('/_api/backup');
    assert(response.status === 200, `backup expected 200, got ${response.status}`);
    const backup = await response.json();
    assert(backup.formatVersion === 3, `unexpected backup formatVersion ${backup.formatVersion}`);
    assert(backup.workspaceSlug === 'default', 'unexpected backup workspaceSlug');
    assert(
      backup.pages.some((page) => page.path === 'smoke/postgresql'),
      'backup missing smoke page'
    );
    const serialized = JSON.stringify(backup);
    assert(!/passwordHash|password_hash|WIKI_SESSION_SECRET|WIKI_ADMIN_PASSPHRASE/.test(serialized), 'backup leaked sensitive fields');
  });

  // 6b. Public agent-ready docs endpoints (unauthenticated, visibility=public only).
  await check('agent-ready public docs endpoints + cache/404', async () => {
    const privatePage = await callRemote('pages', 'createPageCommand', {
      path: 'smoke/private-page',
      title: 'Smoke Private Page',
      description: 'Must never be exposed publicly',
      icon: '',
      content: '# Private\n\nPRIVATE_SMOKE_SECRET',
      tags: [],
      publishState: 'published',
      reason: 'Smoke private fixture'
    });
    assert(privatePage?.path === 'smoke/private-page', 'private smoke fixture not created');

    const pool = new Pool({ connectionString: maintenanceDatabaseUrl() });
    try {
      await pool.query(
        `UPDATE pages SET visibility = 'public'
         WHERE slug = 'smoke/postgresql'
           AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`
      );
      await pool.query(
        `UPDATE pages SET visibility = 'private'
         WHERE slug = 'smoke/private-page'
           AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`
      );
    } finally {
      await pool.end();
    }

    const llms = await fetch(`${base}/llms.txt`);
    assert(llms.status === 200, `llms.txt expected 200, got ${llms.status}`);
    assert(
      (llms.headers.get('content-type') || '').includes('text/plain'),
      `llms.txt unexpected content-type ${llms.headers.get('content-type')}`
    );
    assert(
      /public/i.test(llms.headers.get('cache-control') || '') &&
        /max-age=\d+/i.test(llms.headers.get('cache-control') || ''),
      `llms.txt missing public cache-control: ${llms.headers.get('cache-control')}`
    );
    const llmsText = await llms.text();
    assert(llmsText.includes('Smoke PostgreSQL Updated'), 'llms.txt missing public page title');
    assert(llmsText.includes('/w/default/smoke/postgresql.md'), 'llms.txt missing raw .md URL');
    assert(!llmsText.includes('Smoke Private Page'), 'llms.txt leaked private page title');
    assert(!llmsText.includes('PRIVATE_SMOKE_SECRET'), 'llms.txt leaked private content');
    assert(!llmsText.includes('Welcome to Your Local Wiki KB'), 'llms.txt leaked workspace-only seed page');

    const full = await fetch(`${base}/llms-full.txt?workspace=default`);
    assert(full.status === 200, `llms-full.txt expected 200, got ${full.status}`);
    const fullText = await full.text();
    assert(fullText.includes('Edited by smoke-test.'), 'llms-full.txt missing public page content');
    assert(!fullText.includes('PRIVATE_SMOKE_SECRET'), 'llms-full.txt leaked private content');

    const skill = await fetch(`${base}/skill.md`);
    assert(skill.status === 200, `skill.md expected 200, got ${skill.status}`);
    assert(
      (skill.headers.get('content-type') || '').includes('text/markdown'),
      `skill.md unexpected content-type ${skill.headers.get('content-type')}`
    );
    const skillText = await skill.text();
    for (const needle of ['llms.txt', 'llms-full.txt', '/skill.md', '/w/{workspace}/{path}.md', '/_mcp', 'search_docs']) {
      assert(skillText.includes(needle), `skill.md missing ${needle}`);
    }

    const publicMd = await fetch(`${base}/w/default/smoke/postgresql.md`);
    assert(publicMd.status === 200, `public .md expected 200, got ${publicMd.status}`);
    assert(
      (publicMd.headers.get('content-type') || '').includes('text/markdown'),
      `public .md unexpected content-type ${publicMd.headers.get('content-type')}`
    );
    assert(
      /public/i.test(publicMd.headers.get('cache-control') || ''),
      'public .md missing public cache-control'
    );
    const publicMdText = await publicMd.text();
    assert(publicMdText.includes('Edited by smoke-test.'), 'public .md missing page content');

    const privateMd = await fetch(`${base}/w/default/smoke/private-page.md`);
    assert(privateMd.status === 404, `private .md expected 404, got ${privateMd.status}`);
    const privateMdText = await privateMd.text();
    assert(!privateMdText.includes('PRIVATE_SMOKE_SECRET'), 'private 404 leaked content');
    assert(!privateMdText.includes('Smoke Private Page'), 'private 404 leaked title');

    const workspaceMd = await fetch(`${base}/w/default/home.md`);
    assert(workspaceMd.status === 404, `workspace .md expected 404, got ${workspaceMd.status}`);
    const missingMd = await fetch(`${base}/w/default/smoke/missing.md`);
    assert(missingMd.status === 404, `missing .md expected 404, got ${missingMd.status}`);
    const unknownWorkspaceMd = await fetch(`${base}/w/no-such-workspace/smoke/postgresql.md`);
    assert(
      unknownWorkspaceMd.status === 404,
      `unknown workspace .md expected 404, got ${unknownWorkspaceMd.status}`
    );
  });

  // 6c. Phase 5: public Docs mode, docs.json manifest, MDX whitelist, snippets, OpenAPI, SEO.
  await check('Phase 5 public Docs mode + manifest/MDX/OpenAPI/SEO', async () => {
    const nowIso = new Date().toISOString();
    void nowIso;
    await callRemote('pages', 'createPageCommand', {
      path: 'smoke/mdx-page',
      title: 'Smoke MDX Components',
      description: 'Safe MDX component + snippet rendering',
      icon: '',
      content: [
        '# Smoke MDX',
        '',
        '<Callout type="warning" title="Smoke Callout">Callout body <script>alert(1)</script></Callout>',
        '',
        '<Steps><Step title="First">Step one body</Step></Steps>',
        '',
        '<Tabs labels="One,Two"><Tab label="One">Tab one</Tab></Tabs>',
        '',
        '<CardGroup><Card title="Safe Card" href="/w/default/smoke/postgresql">Card body</Card><Card title="Bad Card" href="javascript:alert(1)">Bad body</Card></CardGroup>',
        '',
        '<Accordion title="Smoke FAQ">Accordion body</Accordion>',
        '',
        `![Smoke asset](/_api/assets/${uploadedAsset.id})`,
        '',
        '```graphviz',
        'a -> b',
        '```',
        '',
        '{{snippet:smoke-snippet}}'
      ].join('\n'),
      tags: [],
      publishState: 'published',
      reason: 'Phase 5 smoke MDX fixture'
    });
    await callRemote('pages', 'createPageCommand', {
      path: 'smoke/api',
      title: 'Smoke API Reference',
      description: 'OpenAPI rendered API doc',
      icon: '',
      content: '# Smoke API Reference\n\nOpenAPI content below.',
      tags: [],
      publishState: 'published',
      reason: 'Phase 5 smoke OpenAPI fixture'
    });
    await callRemote('pages', 'createPageCommand', {
      path: 'smoke/excluded',
      title: 'Smoke Excluded Page',
      description: 'Excluded from public docs navigation',
      icon: '',
      content: '# Excluded\n\nEXCLUDED_SMOKE_CONTENT',
      tags: [],
      publishState: 'published',
      reason: 'Phase 5 smoke exclude fixture'
    });
    await callRemote('pages', 'createPageCommand', {
      path: 'smoke/old',
      title: 'Smoke Old Guide',
      description: 'Legacy public page for manifest redirect',
      icon: '',
      content: '# Old Guide\n\nOLD_GUIDE_SMOKE',
      tags: [],
      publishState: 'published',
      reason: 'Phase 5 smoke redirect fixture'
    });

    const smokePool = new Pool({ connectionString: maintenanceDatabaseUrl() });
    try {
      await smokePool.query(
        `UPDATE pages SET visibility = 'public'
         WHERE slug = ANY($1::text[])
           AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`,
        [['smoke/mdx-page', 'smoke/api', 'smoke/excluded', 'smoke/old']]
      );
    } finally {
      await smokePool.end();
    }

    await callRemote('docs', 'saveDocsSnippetCommand', {
      name: 'smoke-snippet',
      title: 'Smoke Snippet',
      content: 'SNIPPET_SMOKE_CONTENT **bold**'
    });

    const openApiYaml = [
      'openapi: 3.0.3',
      'info:',
      '  title: Smoke API',
      '  version: 1.0.0',
      'paths:',
      '  /smoke-pets:',
      '    get:',
      '      summary: List smoke pets',
      '      responses:',
      "        '200':",
      '          description: OK'
    ].join('\n');

    const savedManifest = await callRemote('docs', 'importDocsManifestCommand', {
      manifest: {
        name: 'Smoke Docs Site',
        branding: {
          name: 'Smoke Docs Site',
          logo: '/favicon.svg',
          colors: { primary: '#123456', accent: '#abcdef' }
        },
        theme: { mode: 'light' },
        navigation: {
          groups: [
            {
              group: 'Smoke Guides',
              pages: ['smoke/postgresql', 'smoke/mdx-page', 'smoke/excluded']
            }
          ]
        },
        versions: [
          { id: 'v1', label: 'v1', default: true },
          { id: 'v2', label: 'v2' }
        ],
        redirects: { 'smoke/old': 'smoke/postgresql' },
        exclude: ['smoke/excluded'],
        openapi: {
          page: 'smoke/api',
          content: openApiYaml,
          tryItOut: false
        }
      }
    });
    assert(savedManifest?.branding?.name === 'Smoke Docs Site', 'docs.json manifest import failed');
    const exportedManifest = await callRemote('docs', 'exportDocsManifest', undefined);
    assert(exportedManifest?.name === 'Smoke Docs Site', 'docs.json manifest export mismatch');

    const docsResponse = await fetch(`${base}/w/default/smoke/postgresql`);
    assert(docsResponse.status === 200, `public docs page expected 200, got ${docsResponse.status}`);
    const docsHtml = await docsResponse.text();
    assert(/public/i.test(docsResponse.headers.get('cache-control') || ''), 'public docs page missing cache-control');
    assert(docsHtml.includes('Smoke Docs Site'), 'public docs page missing manifest branding');
    assert(docsHtml.includes('Smoke Guides'), 'public docs page missing manifest navigation group');
    assert(docsHtml.includes('#123456'), 'public docs page missing manifest theme color');
    assert(docsHtml.includes('rel="canonical"'), 'public docs page missing canonical link');
    assert(docsHtml.includes('property="og:title"'), 'public docs page missing og:title');
    assert(docsHtml.includes('property="og:type" content="article"'), 'public docs page missing og:type article');
    assert(docsHtml.includes('name="twitter:card"'), 'public docs page missing twitter card');
    for (const internal of ['/_edit', '/_reviews', '/_kanban', '/_notes', '/_rbac', '/_tokens', '/_settings']) {
      assert(!docsHtml.includes(internal), `public docs page leaked internal route ${internal}`);
    }
    const docsAuthResponse = await get('/w/default/smoke/postgresql');
    assert(docsAuthResponse.status === 200, 'authenticated public docs page expected 200');
    assert(
      /private/i.test(docsAuthResponse.headers.get('cache-control') || '') &&
        /no-store/i.test(docsAuthResponse.headers.get('cache-control') || ''),
      `authenticated public docs page must be private no-store, got ${docsAuthResponse.headers.get('cache-control')}`
    );
    assert(
      /cookie/i.test(docsAuthResponse.headers.get('vary') || ''),
      'authenticated public docs page missing Vary: Cookie'
    );
    const docsAuthHtml = await docsAuthResponse.text();
    assert(!docsAuthHtml.includes('/_edit'), 'authenticated public docs page rendered internal admin action');
    assert(!docsAuthHtml.includes('/_tokens'), 'authenticated public docs page rendered token admin action');
    assert(!docsAuthHtml.includes('Smoke Admin'), 'authenticated public docs page leaked user name');

    const mdxResponse = await fetch(`${base}/w/default/smoke/mdx-page`);
    assert(mdxResponse.status === 200, `MDX docs page expected 200, got ${mdxResponse.status}`);
    const mdxHtml = await mdxResponse.text();
    for (const marker of ['mdx-callout', 'mdx-steps', 'mdx-tabs', 'mdx-card-group', 'mdx-accordion', 'SNIPPET_SMOKE_CONTENT']) {
      assert(mdxHtml.includes(marker), `MDX docs page missing ${marker}`);
    }
    assert(!mdxHtml.includes('<script>alert(1)'), 'MDX docs page leaked raw script tag');
    assert(!mdxHtml.includes('javascript:alert(1)'), 'MDX docs page leaked javascript: href');
    assert(
      mdxHtml.includes(`/w/default/_assets/${uploadedAsset.id}`),
      'public docs page missing workspace-scoped asset URL'
    );
    assert(
      !mdxHtml.includes(`src="/_api/assets/${uploadedAsset.id}"`),
      'public docs page still exposed internal asset URL'
    );
    assert(
      mdxHtml.includes('/_api/diagrams/kroki/graphviz/'),
      'public docs page missing Kroki diagram URL'
    );

    // Anonymous public asset/Kroki reads: only referenced public assets are readable.
    const publicAssetResponse = await fetch(
      `${base}/w/default/_assets/${uploadedAsset.id}`
    );
    assert(
      publicAssetResponse.status === 200,
      `anonymous public asset expected 200, got ${publicAssetResponse.status}`
    );
    assert(
      publicAssetResponse.headers.get('content-security-policy') === "default-src 'none'; sandbox",
      'public asset CSP header missing'
    );
    assert(
      publicAssetResponse.headers.get('x-content-type-options') === 'nosniff',
      'public asset nosniff missing'
    );
    assert(
      publicAssetResponse.headers.get('content-type') === 'image/png',
      `public asset content-type unexpected: ${publicAssetResponse.headers.get('content-type')}`
    );
    assert(
      /^inline;/i.test(publicAssetResponse.headers.get('content-disposition') || ''),
      'public asset should inline safe image'
    );
    assert(
      Buffer.from(await publicAssetResponse.arrayBuffer()).equals(smokePngBytes),
      'public asset bytes differ from upload'
    );

    const unreferencedPublicAsset = await fetch(
      `${base}/w/default/_assets/${unreferencedAsset.id}`
    );
    assert(
      unreferencedPublicAsset.status === 404,
      `unreferenced public asset expected 404, got ${unreferencedPublicAsset.status}`
    );
    const internalAssetAnon = await fetch(`${base}${uploadedAsset.url}`);
    assert(
      internalAssetAnon.status === 401,
      `anonymous internal asset route expected 401, got ${internalAssetAnon.status}`
    );
    const wrongWorkspaceAsset = await fetch(
      `${base}/w/docs-other/_assets/${uploadedAsset.id}`
    );
    assert(
      wrongWorkspaceAsset.status === 404,
      `wrong-workspace public asset expected 404, got ${wrongWorkspaceAsset.status}`
    );

    const anonymousKroki = await fetch(`${base}/_api/diagrams/kroki/graphviz/abc123`);
    assert(
      anonymousKroki.status === 200,
      `anonymous Kroki render expected 200, got ${anonymousKroki.status}`
    );
    assert(
      anonymousKroki.headers.get('content-security-policy') === "default-src 'none'; sandbox",
      'Kroki response CSP missing'
    );
    assert(
      anonymousKroki.headers.get('x-content-type-options') === 'nosniff',
      'Kroki response nosniff missing'
    );
    assert(
      (anonymousKroki.headers.get('content-type') || '').includes('image/svg+xml'),
      'Kroki response content-type unexpected'
    );
    const anonymousKrokiSvg = await anonymousKroki.text();
    assert(anonymousKrokiSvg.includes('<svg'), 'Kroki response missing SVG');
    assert(!anonymousKrokiSvg.includes('<script'), 'Kroki response leaked script tag');
    assert(anonymousKrokiSvg.includes('#ECECFF'), 'Kroki response stripped safe style colors');

    const apiDocsResponse = await fetch(`${base}/w/default/smoke/api`);
    assert(apiDocsResponse.status === 200, `OpenAPI docs page expected 200, got ${apiDocsResponse.status}`);
    const apiDocsHtml = await apiDocsResponse.text();
    for (const marker of ['Smoke API', '/smoke-pets', 'openapi-operation', 'cURL', 'JavaScript', 'Python']) {
      assert(apiDocsHtml.includes(marker), `OpenAPI docs page missing ${marker}`);
    }

    for (const missingPath of [
      '/w/default/smoke/excluded',
      '/w/default/smoke/private-page',
      '/w/default/home',
      '/w/no-such-workspace/smoke/postgresql'
    ]) {
      const response = await fetch(`${base}${missingPath}`);
      assert(response.status === 404, `${missingPath} expected 404, got ${response.status}`);
      const text = await response.text();
      assert(!text.includes('PRIVATE_SMOKE_SECRET'), `${missingPath} leaked private content`);
      assert(!text.includes('EXCLUDED_SMOKE_CONTENT'), `${missingPath} leaked excluded content`);
    }

    const redirectPage = await fetch(`${base}/w/default/smoke/old`, { redirect: 'manual' });
    assert(redirectPage.status === 308, `manifest redirect expected 308, got ${redirectPage.status}`);
    assert(
      redirectPage.headers.get('location') === '/w/default/smoke/postgresql',
      `manifest redirect location mismatch: ${redirectPage.headers.get('location')}`
    );
    assert(
      (redirectPage.headers.get('cache-control') || '').includes('no-store'),
      `manifest redirect must be no-store, got ${redirectPage.headers.get('cache-control')}`
    );
    const redirectMd = await fetch(`${base}/w/default/smoke/old.md`, { redirect: 'manual' });
    assert(redirectMd.status === 308, `manifest .md redirect expected 308, got ${redirectMd.status}`);
    assert(
      redirectMd.headers.get('location') === '/w/default/smoke/postgresql.md',
      `manifest .md redirect location mismatch: ${redirectMd.headers.get('location')}`
    );

    const llmsAfterManifest = await (await fetch(`${base}/llms.txt`)).text();
    assert(!llmsAfterManifest.includes('Smoke Excluded Page'), 'excluded page leaked into llms.txt');

    const sitemap = await fetch(`${base}/sitemap.xml`);
    assert(sitemap.status === 200, `sitemap expected 200, got ${sitemap.status}`);
    assert((sitemap.headers.get('content-type') || '').includes('xml'), 'sitemap content-type not xml');
    const sitemapText = await sitemap.text();
    assert(sitemapText.includes(`${base}/w/default/smoke/postgresql`), 'sitemap missing absolute public URL');
    assert(!sitemapText.includes('smoke/excluded'), 'sitemap included excluded page');
    assert(!sitemapText.includes('smoke/private-page'), 'sitemap included private page');
    assert(!sitemapText.includes('/_edit'), 'sitemap included internal routes');

    const robots = await fetch(`${base}/robots.txt`);
    assert(robots.status === 200, `robots.txt expected 200, got ${robots.status}`);
    const robotsText = await robots.text();
    assert(robotsText.includes(`Sitemap: ${base}/sitemap.xml`), 'robots.txt missing absolute sitemap reference');
    assert(robotsText.includes('Disallow: /_edit'), 'robots.txt missing /_edit disallow');
    assert(!/^Disallow: \/_api$/m.test(robotsText), 'robots.txt must not block all /_api paths');

    const searchIncluded = await fetch(`${base}/w/default/search?q=Smoke%20PostgreSQL`);
    assert(searchIncluded.status === 200, `public docs search expected 200, got ${searchIncluded.status}`);
    const searchIncludedText = await searchIncluded.text();
    assert(searchIncludedText.includes('Smoke PostgreSQL Updated'), 'public docs search missing public result');
    const searchExcluded = await fetch(`${base}/w/default/search?q=EXCLUDED_SMOKE_CONTENT`);
    assert(searchExcluded.status === 200, `public docs search excluded expected 200, got ${searchExcluded.status}`);
    const searchExcludedText = await searchExcluded.text();
    assert(!searchExcludedText.includes('Smoke Excluded Page'), 'public docs search leaked excluded page');
  });

  // 6d. Phase 6B Reader Assistant reindex + RAG ask/citations/unanswered/handoff.
  await check('Phase 6B Reader Assistant RAG, citations, unanswered, handoff', async () => {
    const reindex = await runCommandAsync(
      pnpmCommand,
      ['--silent', 'run', 'docs:reindex', '--workspace', 'default', '--format', 'json'],
      {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: databaseUrl, ...providerEnv },
        shell: isWindows
      }
    );
    assert(
      reindex.status === 0,
      `docs:reindex exited ${reindex.status}: ${(reindex.stderr || reindex.stdout || '').trim().slice(0, 400)}`
    );
    const reindexReport = JSON.parse(reindex.stdout || '{}');
    assert(
      reindexReport.mode === 'full' && reindexReport.pagesTotal > 0,
      `docs:reindex report unexpected: ${JSON.stringify(reindexReport)}`
    );
    assert(
      reindexReport.chunksInserted > 0,
      `docs:reindex inserted no chunks: ${JSON.stringify(reindexReport)}`
    );

    const publicPage = await fetch(`${base}/w/default/smoke/postgresql`);
    assert(publicPage.status === 200, `public docs page for reader expected 200, got ${publicPage.status}`);
    const publicHtml = await publicPage.text();
    assert(
      publicHtml.includes('Ask Docs') || publicHtml.includes('Reader Assistant'),
      'public docs page missing Reader Assistant widget'
    );
    assert(!publicHtml.includes('smoke-chat-key'), 'public docs page leaked provider key');

    const askResponse = await fetch(`${base}/w/default/_api/reader/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What did smoke-test edit?' })
    });
    assert(askResponse.status === 200, `reader ask expected 200, got ${askResponse.status}`);
    assert(
      askResponse.headers.get('cache-control') === 'no-store',
      `reader ask must keep no-store cache-control, got ${askResponse.headers.get('cache-control')}`
    );
    assert(
      askResponse.headers.get('x-content-type-options') === 'nosniff',
      'reader ask missing nosniff header'
    );
    const askJson = await askResponse.json();
    assert(
      askJson.status === 'answered' && askJson.answered === true,
      `reader ask did not answer: ${JSON.stringify(askJson)}`
    );
    assert(
      Array.isArray(askJson.citations) && askJson.citations.length > 0,
      'reader ask missing citations'
    );
    assert(
      askJson.citations.some((citation) => String(citation.url).startsWith('/w/default/smoke/postgresql')),
      `reader citation missing public smoke page URL: ${JSON.stringify(askJson.citations)}`
    );
    assert(
      askJson.citations.every((citation) => String(citation.url).startsWith('/w/default/')),
      'reader citations exposed non-public URL'
    );

    const unansweredResponse = await fetch(`${base}/w/default/_api/reader/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Please answer this unanswered-smoke question' })
    });
    assert(
      unansweredResponse.status === 200,
      `reader unanswered ask expected 200, got ${unansweredResponse.status}`
    );
    const unansweredJson = await unansweredResponse.json();
    assert(
      unansweredJson.status === 'unanswered' &&
        unansweredJson.unanswered === true &&
        unansweredJson.handoffAvailable === true &&
        Array.isArray(unansweredJson.citations) &&
        unansweredJson.citations.length === 0,
      `reader unanswered response unexpected: ${JSON.stringify(unansweredJson)}`
    );

    const handoffResponse = await fetch(`${base}/w/default/_api/reader/handoff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: 'Please answer this unanswered-smoke question',
        pagePath: 'smoke/postgresql',
        pageUrl: '/w/default/smoke/postgresql',
        contact: 'smoke@example.com'
      })
    });
    assert(handoffResponse.status === 201, `reader handoff expected 201, got ${handoffResponse.status}`);
    assert(
      handoffResponse.headers.get('cache-control') === 'no-store',
      `reader handoff must keep no-store cache-control, got ${handoffResponse.headers.get('cache-control')}`
    );
    const handoffJson = await handoffResponse.json();
    assert(
      typeof handoffJson.referenceId === 'string' && handoffJson.status === 'open',
      `reader handoff response unexpected: ${JSON.stringify(handoffJson)}`
    );
    ragHandoffReferenceId = handoffJson.referenceId;

    const missingWorkspace = await fetch(`${base}/w/no-such-workspace/_api/reader/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What did smoke-test edit?' })
    });
    assert(
      missingWorkspace.status === 404,
      `reader ask invalid workspace expected 404, got ${missingWorkspace.status}`
    );
    const missingHandoff = await fetch(`${base}/w/no-such-workspace/_api/reader/handoff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Any public docs?' })
    });
    assert(
      missingHandoff.status === 404,
      `reader handoff invalid workspace expected 404, got ${missingHandoff.status}`
    );
    const wrongType = await fetch(`${base}/w/default/_api/reader/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ question: 'What did smoke-test edit?' })
    });
    assert(
      wrongType.status === 415,
      `reader ask wrong content-type expected 415, got ${wrongType.status}`
    );
  });

  // 7. MCP token issue + tools/list + tools/call.
  await check('MCP token + tools/list + tools/call', async () => {
    const issued = await callRemote('mcp', 'createMcpTokenCommand', {
      name: 'Smoke Agent',
      workspaceId: 'default',
      scopes: ['mcp:read', 'mcp:write', 'pages:read', 'pages:write'],
      expirationPreset: '1h',
      customExpiresAt: ''
    });
    assert(issued?.plaintextToken?.startsWith('wkb_'), 'MCP token not issued');
    const headers = {
      Authorization: `Bearer ${issued.plaintextToken}`,
      'Content-Type': 'application/json'
    };
    const anonMcp = await fetch(`${base}/_mcp`);
    assert(anonMcp.status === 401, `anonymous /_mcp expected 401, got ${anonMcp.status}`);
    const listResponse = await fetch(`${base}/_mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    });
    assert(listResponse.status === 200, `MCP tools/list expected 200, got ${listResponse.status}`);
    const listJson = await listResponse.json();
    const toolNames = (listJson.result?.tools || []).map((tool) => tool.name);
    assert(toolNames.includes('get_agent_guide'), 'MCP tool list missing get_agent_guide');
    assert(toolNames.includes('list_pages'), 'MCP tool list missing list_pages');
    assert(toolNames.includes('get_page'), 'MCP tool list missing get_page');
    for (const toolName of ['search_docs', 'get_page_by_slug', 'list_nav_tree', 'list_api_endpoints']) {
      assert(toolNames.includes(toolName), `MCP tool list missing ${toolName}`);
    }

    const callResponse = await fetch(`${base}/_mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_page', arguments: { path: 'smoke/postgresql' } }
      })
    });
    assert(callResponse.status === 200, `MCP tools/call expected 200, got ${callResponse.status}`);
    const callJson = await callResponse.json();
    assert(!callJson.result?.isError, `MCP get_page failed: ${JSON.stringify(callJson.result)}`);
    const toolText = callJson.result?.content?.[0]?.text || '';
    assert(toolText.includes('Smoke PostgreSQL Updated'), 'MCP get_page did not return edited page');
    assert(toolText.includes('Edited by smoke-test.'), 'MCP get_page missing page content');

    async function callTool(id, name, args) {
      const response = await fetch(`${base}/_mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      });
      assert(response.status === 200, `MCP ${name} expected HTTP 200, got ${response.status}`);
      const json = await response.json();
      assert(!json.result?.isError, `MCP ${name} failed: ${JSON.stringify(json.result)}`);
      return json.result?.content?.[0]?.text || '';
    }

    const searchDocsText = await callTool(3, 'search_docs', { query: '', limit: 50 });
    assert(searchDocsText.includes('smoke/postgresql'), 'MCP search_docs missing smoke page');

    const bySlugText = await callTool(4, 'get_page_by_slug', { slug: 'smoke/postgresql' });
    assert(bySlugText.includes('Smoke PostgreSQL Updated'), 'MCP get_page_by_slug missing edited page');
    assert(bySlugText.includes('Edited by smoke-test.'), 'MCP get_page_by_slug missing page content');

    const navTreeText = await callTool(5, 'list_nav_tree', {});
    assert(navTreeText.includes('smoke/postgresql'), 'MCP list_nav_tree missing smoke page');

    const apiEndpointsText = await callTool(6, 'list_api_endpoints', {});
    for (const endpointPath of ['/llms.txt', '/llms-full.txt', '/skill.md', '/_mcp', '/sitemap.xml', '/smoke-pets']) {
      assert(apiEndpointsText.includes(endpointPath), `MCP list_api_endpoints missing ${endpointPath}`);
    }
  });

  // 7b. Phase 6B Docs Analytics events + protected admin page.
  await check('Phase 6B Docs Analytics + reader handoff admin view', async () => {
    const copyResult = await callRemote('analytics', 'recordPageCopyCommand', {
      pagePath: 'smoke/postgresql'
    });
    assert(
      copyResult?.recorded === true,
      `recordPageCopyCommand failed: ${JSON.stringify(copyResult)}`
    );
    let summary = await callRemote('analytics', 'fetchAnalyticsSummary', undefined);
    for (
      let attempt = 0;
      attempt < 20 && !(summary?.mcpTools?.total > 0);
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      summary = await callRemote('analytics', 'fetchAnalyticsSummary', undefined);
    }
    assert(summary?.workspaceSlug === 'default', 'analytics summary workspace mismatch');
    assert(summary.copyMarkdown.total >= 1, 'analytics missing copy event total');
    assert(
      summary.copyMarkdown.topPages.some(
        (item) => item.pagePath === 'smoke/postgresql' && item.count >= 1
      ),
      'analytics missing top copied page'
    );
    assert(
      summary.mcpTools.total > 0 && summary.mcpTools.tools.length > 0,
      `analytics missing MCP tool stats: ${JSON.stringify(summary.mcpTools)}`
    );
    assert(
      summary.mcpTools.tools.some((tool) => tool.toolName === 'get_page' && tool.count >= 1),
      'analytics missing MCP get_page count'
    );
    assert(Array.isArray(summary.zeroResultQueries), 'analytics missing zero-result query list');
    const escalations = await callRemote('analytics', 'fetchReaderEscalations', undefined);
    assert(
      Array.isArray(escalations) &&
        escalations.some((item) => item.id === ragHandoffReferenceId),
      'analytics missing reader handoff record'
    );
    const reindexResult = await callRemote('analytics', 'reindexDocsCommand', {});
    assert(
      reindexResult?.mode === 'full' &&
        reindexResult.pagesSkipped === reindexResult.pagesTotal &&
        reindexResult.chunksInserted === 0,
      `analytics reindex expected unchanged docs: ${JSON.stringify(reindexResult)}`
    );
    const analyticsPage = await get('/_analytics');
    assert(
      analyticsPage.status === 200,
      `authenticated /_analytics expected 200, got ${analyticsPage.status}`
    );
    const analyticsHtml = await analyticsPage.text();
    assert(analyticsHtml.includes('Docs Analytics'), 'analytics page missing heading');
    const anonAnalytics = await fetch(`${base}/_analytics`, { redirect: 'manual' });
    assert(
      anonAnalytics.status === 303,
      `anonymous /_analytics expected 303, got ${anonAnalytics.status}`
    );
  });

  // 8. UI route reachability + clear manual items (no Playwright installed).
  await check('core UI routes reachable', async () => {
    for (const route of ['/', '/home', '/_auth?mode=signup', '/_draw', '/_kanban', '/_reviews', '/_tokens', '/_settings']) {
      const response = await get(route);
      assert(
        response.status === 200,
        `authenticated ${route} expected 200, got ${response.status}`
      );
    }
  });

  await check('signout at end clears session', async () => {
    await callRemote('auth', 'signOutUserCommand', undefined);
    assert(!authCookie, 'final signout did not clear cookie');
    const response = await get('/home', { cookie: false });
    assert(response.status === 303, `post-logout /home expected 303, got ${response.status}`);
  });

  // 9. Phase 6A GitHub webhook HMAC rejection/acceptance + docs:check CLI.
  await check('GitHub webhook signature rejection/acceptance + docs:check', async () => {
    const webhookUrl = `${base}/_api/webhooks/github`;
    const pingBody = JSON.stringify({ zen: 'Keep it logically awesome.' });
    const sign = (body, secret) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

    const unsigned = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'x-github-event': 'ping' },
      body: pingBody
    });
    assert(unsigned.status === 401, `unsigned webhook expected 401, got ${unsigned.status}`);

    const wrongSignature = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'x-github-event': 'ping',
        'x-hub-signature-256': sign(pingBody, 'wrong-smoke-secret')
      },
      body: pingBody
    });
    assert(
      wrongSignature.status === 401,
      `wrong-signature webhook expected 401, got ${wrongSignature.status}`
    );

    const signedPing = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'x-github-event': 'ping',
        'x-hub-signature-256': sign(pingBody, testWebhookSecret)
      },
      body: pingBody
    });
    assert(signedPing.status === 200, `signed ping expected 200, got ${signedPing.status}`);
    const pingJson = await signedPing.json();
    assert(pingJson.event === 'ping' && pingJson.status === 'pong', 'signed ping response unexpected');

    const pushBody = JSON.stringify({
      repository: { full_name: 'smoke/unmapped' },
      ref: 'refs/heads/main',
      after: 'smoke-sha',
      commits: []
    });
    const signedPush = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'x-github-event': 'push',
        'x-hub-signature-256': sign(pushBody, testWebhookSecret)
      },
      body: pushBody
    });
    assert(signedPush.status === 202, `unmapped signed push expected 202, got ${signedPush.status}`);
    const pushJson = await signedPush.json();
    assert(pushJson.status === 'ignored', `unmapped signed push expected ignored, got ${pushJson.status}`);

    const docsCheck = spawnSync(pnpmCommand, ['run', 'docs:check'], {
      cwd: ROOT,
      encoding: 'utf8',
      shell: isWindows
    });
    assert(
      docsCheck.status === 0,
      `docs:check exited ${docsCheck.status}: ${(docsCheck.stderr || docsCheck.stdout || '').trim()}`
    );
    assert(
      (docsCheck.stdout || '').includes('docs validation: PASS'),
      'docs:check did not report PASS'
    );
  });

  const packageJson = JSON.parse(
    await (await import('node:fs/promises')).readFile(path.join(ROOT, 'package.json'), 'utf8')
  );
  const hasPlaywright = JSON.stringify({ ...packageJson.dependencies, ...packageJson.devDependencies }).includes(
    'playwright'
  );
  log('Manual/browser-only items (no Playwright dependency installed; cannot be verified headless by this script):');
  log('  - Excalidraw canvas draw/drag/import/export UI and visual Kroki/PlantUML network rendering.');
  log('  - Real browser drag-and-drop Kanban UI/WIP badge/task detail sheet.');
  log('  - Browser file-drop asset UI and download button UX.');
  log('  - External MCP client connection using the generated token snippet.');
  if (hasPlaywright) log('  NOTE: Playwright is present in package.json; consider adding headless UI specs.');
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  fail('smoke bootstrap', error);
} finally {
  stopServer();
  if (krokiServer) {
    krokiServer.closeAllConnections?.();
    await new Promise((resolve) => krokiServer.close(() => resolve())).catch(() => undefined);
    krokiServer = null;
  }
  if (providerServer) {
    providerServer.closeAllConnections?.();
    await new Promise((resolve) => providerServer.close(() => resolve())).catch(() => undefined);
    providerServer = null;
  }
  if (assetsDir) {
    await rm(assetsDir, { recursive: true, force: true }).catch(() => undefined);
  }
  try {
    // Reset lolobase_test back to the seeded baseline and verify schema again.
    log('Resetting lolobase_test to seeded baseline...');
    const reset = spawnSync(
      pnpmCommand,
      ['exec', 'vitest', 'run', 'src/lib/server/db/phase1-live.spec.ts', '--reporter=dot'],
      {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: databaseUrl },
        shell: isWindows,
        stdio: 'inherit'
      }
    );
    if (reset.status !== 0) {
      fail('post-smoke test DB reset', new Error(`phase1-live reset exited ${reset.status}`));
    } else {
      log('Test DB reset to seeded baseline.');
    }
  } catch (error) {
    fail('post-smoke test DB reset', error);
  }
}

const failed = checks.filter((item) => !item.ok);
console.log('');
console.log(`Smoke summary: ${checks.length - failed.length}/${checks.length} checks passed.`);
if (failed.length > 0) {
  console.error('Failed checks:');
  for (const item of failed) console.error(` - ${item.name}: ${item.error}`);
  exitCode = 1;
}
process.exit(exitCode);
