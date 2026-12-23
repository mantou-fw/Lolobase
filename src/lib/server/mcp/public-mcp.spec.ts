import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../../hooks.server.js';
import {
	DELETE as mcpDelete,
	GET as mcpGet,
	OPTIONS as mcpOptions,
	POST as mcpPost
} from '../../../routes/w/[workspace]/mcp/+server.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import { getPool, withTx } from '../db/client.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { insertPage } from '../repositories/page.repo.js';
import { insertWorkspace } from '../repositories/workspace.repo.js';
import { resetCacheStoreForTests } from '../cache/cache-store.js';
import { resetRouteRateLimitsForTests, hashClientAddress } from '../security/route-limits.js';
import { importWorkspaceDocsManifest } from '../services/docs-manifest.service.js';
import { updateWorkspaceDocsManifest } from '../repositories/workspace.repo.js';
import { PUBLIC_MCP_TOOLS } from './public-mcp.js';

loadTestEnv();

const ORG_B_ID = '00000000-0000-4000-8000-0000000000b2';
const ORG_B_WORKSPACE = 'org-b-docs';

const OPENAPI_SPEC = {
	openapi: '3.0.0',
	info: { title: 'Widget API', version: '1.0.0' },
	paths: {
		'/widgets': {
			get: {
				summary: 'List widgets',
				responses: { '200': { description: 'ok' } }
			}
		}
	}
};

const MANIFEST = {
	name: 'Public MCP Docs',
	navigation: {
		groups: [{ group: 'Guides', pages: ['guides/install', 'guides/cjk'] }]
	},
	exclude: ['secret/excluded'],
	openapi: {
		content: JSON.stringify(OPENAPI_SPEC),
		page: 'guides/install'
	}
};

const basePage = {
	workspaceId: 'default',
	description: '',
	icon: '',
	tags: [] as string[],
	publishState: 'published' as const,
	outboundTargets: [] as string[],
	visibility: 'public' as const,
	now: new Date().toISOString()
};

const CANARY_PRIVATE = 'PRIVATE_CANARY_CONTENT';
const CANARY_DRAFT = 'DRAFT_CANARY_CONTENT';
const CANARY_WORKSPACE = 'WORKSPACE_CANARY_CONTENT';
const CANARY_EXCLUDED = 'EXCLUDED_CANARY_CONTENT';
const CANARY_ORG_B = 'ORG_B_CANARY_CONTENT';

type AnyHandler = (event: Record<string, unknown>) => Promise<Response>;

interface InvokeOptions {
	method?: 'GET' | 'POST' | 'OPTIONS' | 'DELETE';
	workspace?: string;
	body?: unknown;
	rawBody?: string;
	accept?: string;
	client?: string;
	userAgent?: string;
	orgId?: string;
}

async function invokeMcp(options: InvokeOptions = {}): Promise<Response> {
	const method = options.method ?? 'POST';
	const workspace = options.workspace ?? 'default';
	const url = new URL(`https://docs.example/w/${workspace}/mcp`);
	const headers: Record<string, string> = {};
	if (options.accept) headers.accept = options.accept;
	if (options.userAgent) headers['user-agent'] = options.userAgent;
	let request: Request;
	if (method === 'POST') {
		headers['content-type'] = 'application/json';
		request = new Request(url, {
			method,
			headers,
			body: options.rawBody ?? JSON.stringify(options.body ?? {})
		});
	} else {
		request = new Request(url, { method, headers });
	}
	const handler = (
		method === 'GET'
			? mcpGet
			: method === 'OPTIONS'
				? mcpOptions
				: method === 'DELETE'
					? mcpDelete
					: mcpPost
	) as unknown as AnyHandler;
	const run = () =>
		handler({
			request,
			url,
			params: { workspace },
			locals: { user: null, role: null, workspaceSlug: null },
			getClientAddress: () => options.client ?? '203.0.113.7'
		});
	if (options.orgId) {
		return runWithTenantContext({ orgId: options.orgId, source: 'session' }, run);
	}
	return run();
}

function rpc(method: string, params?: Record<string, unknown>, id: string | number = 1) {
	return { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };
}

interface ToolCallOutcome {
	isError: boolean;
	text: string;
	parsed: unknown;
}

async function callTool(
	name: string,
	args: Record<string, unknown> = {},
	options: InvokeOptions = {}
): Promise<ToolCallOutcome> {
	const response = await invokeMcp({
		...options,
		body: rpc('tools/call', { name, arguments: args })
	});
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type') ?? '').toContain('application/json');
	const payload = (await response.json()) as {
		result?: { isError?: boolean; content?: Array<{ type: string; text: string }> };
	};
	const result = payload.result;
	expect(result).toBeTruthy();
	const text = result?.content?.[0]?.text ?? '';
	let parsed: unknown = null;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = null;
	}
	return { isError: Boolean(result?.isError), text, parsed };
}

describe.skipIf(!hasTestDatabaseUrl())('Phase 1 E4.1 anonymous public MCP', () => {
	const savedEnv: Record<string, string | undefined> = {};
	const ENV_KEYS = ['MCP_MAX_BODY_BYTES', 'MCP_MAX_BATCH_ITEMS', 'MCP_MAX_BATCH_CONCURRENCY', 'MCP_IP_RATE_LIMIT_PER_MIN'] as const;

	beforeAll(async () => {
		for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
		await resetTestDatabase();
		await importWorkspaceDocsManifest('default', MANIFEST);

		const now = new Date().toISOString();
		const seedPage = async (input: {
			path: string;
			title: string;
			content: string;
			visibility?: 'public' | 'private' | 'workspace';
			publishState?: 'published' | 'draft';
			frontmatter?: Record<string, unknown>;
		}) => {
			await insertPage({
				...basePage,
				now,
				path: input.path,
				title: input.title,
				content: input.content,
				visibility: input.visibility ?? 'public',
				publishState: input.publishState ?? 'published',
				...(input.frontmatter ? { frontmatter: input.frontmatter } : {})
			});
		};

		await seedPage({
			path: 'guides/install',
			title: 'Install Guide',
			content: '# Install\n\ninstallation instructions for macOS and Linux.'
		});
		await seedPage({
			path: 'guides/cjk',
			title: '安裝指南',
			content: '# 安裝\n\n繁體中文 install 教學。'
		});
		await seedPage({
			path: 'guides/xss',
			title: 'XSS <script>alert(1)</script>',
			content: '# XSS\n\n<script>alert("xss")</script> <img src=x onerror=alert(1)>'
		});
		await seedPage({
			path: 'private/secret',
			title: 'Private Canary',
			content: CANARY_PRIVATE,
			visibility: 'private',
			frontmatter: {
				openapi: JSON.stringify({
					openapi: '3.0.0',
					info: { title: 'Private API', version: '1.0.0' },
					paths: { '/private-widgets': { get: { responses: { '200': { description: 'ok' } } } } }
				})
			}
		});
		await seedPage({
			path: 'draft/wip',
			title: 'Draft Canary',
			content: CANARY_DRAFT,
			publishState: 'draft'
		});
		await seedPage({
			path: 'workspace/only',
			title: 'Workspace Canary',
			content: CANARY_WORKSPACE,
			visibility: 'workspace'
		});
		await seedPage({
			path: 'secret/excluded',
			title: 'Excluded Canary',
			content: CANARY_EXCLUDED
		});

		await insertWorkspace({
			slug: 'no-spec',
			name: 'No Spec Docs',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: false,
			isDefault: false,
			now
		});
		await updateWorkspaceDocsManifest('no-spec', { name: 'No Spec Docs' });

		// Second organization with its own workspace to prove cross-org isolation.
		await getPool().query(
			`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Public MCP Org B', 'public-mcp-org-b')`,
			[ORG_B_ID]
		);
		await runWithTenantContext({ orgId: ORG_B_ID, source: 'session' }, () =>
			withTx(async () => {
				await insertWorkspace({
					organizationId: ORG_B_ID,
					slug: ORG_B_WORKSPACE,
					name: 'Org B Docs',
					description: '',
					icon: '',
					homePath: 'home',
					showDraftsInSidebar: false,
					isDefault: true,
					now
				});
				await updateWorkspaceDocsManifest(ORG_B_WORKSPACE, { name: 'Org B Docs' });
				await insertPage({
					...basePage,
					workspaceId: ORG_B_WORKSPACE,
					path: 'orgb/secret',
					title: 'Org B Page',
					content: CANARY_ORG_B
				});
			})
		);
	});

	beforeEach(() => {
		resetRouteRateLimitsForTests();
		resetCacheStoreForTests();
		for (const key of ENV_KEYS) delete process.env[key];
	});

	afterEach(() => {
		resetRouteRateLimitsForTests();
		for (const key of ENV_KEYS) {
			if (savedEnv[key] === undefined) delete process.env[key];
			else process.env[key] = savedEnv[key];
		}
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('initialize advertises MCP 2025-03-26 with read-only tools only', async () => {
		const response = await invokeMcp({ body: rpc('initialize') });
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const payload = (await response.json()) as {
			result: {
				protocolVersion: string;
				capabilities: Record<string, unknown>;
				serverInfo: { name: string };
			};
		};
		expect(payload.result.protocolVersion).toBe('2025-03-26');
		expect(payload.result.serverInfo.name).toBe('lolobase-public-mcp');
		expect(Object.keys(payload.result.capabilities)).toEqual(['tools']);
	});

	it('tools/list exposes exactly the 4 read-only tools plus the list_nav alias, zero write tools', async () => {
		const response = await invokeMcp({ body: rpc('tools/list') });
		expect(response.status).toBe(200);
		const payload = (await response.json()) as {
			result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> };
		};
		const tools = payload.result.tools;
		expect(tools.map((tool) => tool.name)).toEqual([
			'search_docs',
			'get_page',
			'list_nav',
			'list_nav_tree',
			'list_api_endpoints'
		]);
		expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
		for (const writeName of [
			'create_page',
			'update_page',
			'add_comment',
			'submit_edit_proposal',
			'create_note',
			'update_note',
			'delete_note',
			'create_kanban_task',
			'update_kanban_task',
			'move_kanban_task',
			'delete_kanban_task'
		]) {
			expect(tools.map((tool) => tool.name)).not.toContain(writeName);
		}
		expect(PUBLIC_MCP_TOOLS.every((tool) => typeof tool.execute === 'function')).toBe(true);
	});

	it('search_docs returns only public published non-excluded pages', async () => {
		const install = await callTool('search_docs', { query: 'installation' });
		expect(install.isError).toBe(false);
		const installPaths = (install.parsed as { results: Array<{ path: string }> }).results.map(
			(item) => item.path
		);
		expect(installPaths).toContain('guides/install');
		expect(installPaths).not.toContain('private/secret');
		expect(installPaths).not.toContain('draft/wip');
		expect(installPaths).not.toContain('workspace/only');
		expect(installPaths).not.toContain('secret/excluded');

		for (const canary of ['canary', CANARY_PRIVATE, CANARY_DRAFT, CANARY_WORKSPACE, CANARY_EXCLUDED]) {
			const outcome = await callTool('search_docs', { q: canary });
			expect(outcome.text).not.toContain(CANARY_PRIVATE);
			expect(outcome.text).not.toContain(CANARY_DRAFT);
			expect(outcome.text).not.toContain(CANARY_WORKSPACE);
			expect(outcome.text).not.toContain(CANARY_EXCLUDED);
		}

		// CJK query still works through the shared hybrid service.
		const cjk = await callTool('search_docs', { query: '繁體中文' });
		expect(cjk.text).toContain('guides/cjk');

		// Unknown workspaces are a uniform transport-level 404 (same as public docs).
		const unknown = await invokeMcp({
			workspace: 'no-such-workspace',
			body: rpc('tools/call', { name: 'search_docs', arguments: { query: 'installation' } })
		});
		expect(unknown.status).toBe(404);
		expect(await unknown.text()).toBe('Not found');
	});

	it('get_page returns public content and one identical not-found error for every hidden state', async () => {
		const found = await callTool('get_page', { path: 'guides/install' });
		expect(found.isError).toBe(false);
		const page = found.parsed as { path: string; title: string; content: string };
		expect(page.path).toBe('guides/install');
		expect(page.title).toBe('Install Guide');
		expect(page.content).toContain('installation instructions');

		const hidden = [
			'private/secret',
			'draft/wip',
			'workspace/only',
			'secret/excluded',
			'does/not/exist',
			'orgb/secret'
		];
		const messages = new Set<string>();
		for (const path of hidden) {
			const outcome = await callTool('get_page', { path });
			expect(outcome.isError).toBe(true);
			messages.add(outcome.text);
			for (const canary of [CANARY_PRIVATE, CANARY_DRAFT, CANARY_WORKSPACE, CANARY_EXCLUDED, CANARY_ORG_B]) {
				expect(outcome.text).not.toContain(canary);
			}
		}
		expect([...messages]).toEqual(['Page not found.']);

		// Invalid/reserved paths produce the exact same error.
		for (const path of ['', '_internal', 'mcp', '../etc/passwd']) {
			const outcome = await callTool('get_page', { path });
			expect(outcome.isError).toBe(true);
			expect(outcome.text).toBe('Page not found.');
		}
	});

	it('list_nav and list_nav_tree return identical public-only navigation', async () => {
		const nav = await callTool('list_nav');
		const alias = await callTool('list_nav_tree');
		expect(nav.isError).toBe(false);
		expect(alias.text).toBe(nav.text);
		expect(nav.text).toContain('guides/install');
		expect(nav.text).toContain('guides/cjk');
		expect(nav.text).not.toContain('private/secret');
		expect(nav.text).not.toContain('draft/wip');
		expect(nav.text).not.toContain('workspace/only');
		expect(nav.text).not.toContain('secret/excluded');

		const unknown = await invokeMcp({
			workspace: 'no-such-workspace',
			body: rpc('tools/call', { name: 'list_nav', arguments: {} })
		});
		expect(unknown.status).toBe(404);
	});

	it('list_api_endpoints reuses the OpenAPI parser for public specs and is empty without one', async () => {
		const endpoints = await callTool('list_api_endpoints');
		expect(endpoints.isError).toBe(false);
		const parsed = endpoints.parsed as { endpoints: Array<{ method: string; path: string }> };
		expect(parsed.endpoints).toEqual(
			expect.arrayContaining([expect.objectContaining({ method: 'GET', path: '/widgets' })])
		);
		expect(endpoints.text).not.toContain('/private-widgets');

		const noSpec = await callTool('list_api_endpoints', {}, { workspace: 'no-spec' });
		expect(noSpec.parsed).toEqual({ endpoints: [] });

		const unknown = await invokeMcp({
			workspace: 'no-such-workspace',
			body: rpc('tools/call', { name: 'list_api_endpoints', arguments: {} })
		});
		expect(unknown.status).toBe(404);
	});

	it('rejects write tool names and unknown methods without mutating data', async () => {
		const before = await getPool().query<{ count: number }>('SELECT count(*)::int AS count FROM pages');
		const write = await callTool('create_page', {
			path: 'evil/created',
			title: 'Evil',
			content: 'nope'
		});
		expect(write.isError).toBe(true);
		expect(write.text).toContain('not available');
		const after = await getPool().query<{ count: number }>('SELECT count(*)::int AS count FROM pages');
		expect(Number(after.rows[0]!.count)).toBe(Number(before.rows[0]!.count));

		const unknownMethod = await invokeMcp({ body: rpc('resources/write', { uri: 'wiki://default/x' }) });
		const payload = (await unknownMethod.json()) as { error?: { code?: number } };
		expect(payload.error?.code).toBe(-32601);

		const notification = await invokeMcp({ body: rpc('notifications/initialized') });
		expect(notification.status).toBe(202);
	});

	it('supports GET metadata, OPTIONS preflight, and rejects DELETE with 405', async () => {
		const get = await invokeMcp({ method: 'GET' });
		expect(get.status).toBe(200);
		expect(get.headers.get('cache-control')).toBe('no-store');
		const meta = (await get.json()) as { protocolVersion: string; readOnly: boolean; tools: string[] };
		expect(meta.protocolVersion).toBe('2025-03-26');
		expect(meta.readOnly).toBe(true);
		expect(meta.tools).toEqual(PUBLIC_MCP_TOOLS.map((tool) => tool.name));

		const sse = await invokeMcp({ method: 'GET', accept: 'text/event-stream' });
		expect(sse.status).toBe(405);

		const options = await invokeMcp({ method: 'OPTIONS' });
		expect(options.status).toBe(204);
		expect(options.headers.get('access-control-allow-origin')).toBe('*');
		expect(options.headers.get('access-control-allow-methods')).toContain('POST');
		expect(options.headers.get('cache-control')).toBe('no-store');

		const del = await invokeMcp({ method: 'DELETE' });
		expect(del.status).toBe(405);
		expect(del.headers.get('allow')).toBe('GET, POST, OPTIONS');
		expect(del.headers.get('cache-control')).toBe('no-store');
	});

	it('returns a uniform 404 for unknown and cross-org workspaces (no existence leak)', async () => {
		const unknownPost = await invokeMcp({ workspace: 'no-such-workspace', body: rpc('initialize') });
		const unknownGet = await invokeMcp({ method: 'GET', workspace: 'no-such-workspace' });
		expect(unknownPost.status).toBe(404);
		expect(unknownGet.status).toBe(404);
		expect(await unknownPost.text()).toBe('Not found');
		expect(await unknownGet.text()).toBe('Not found');
		expect(unknownPost.headers.get('cache-control')).toBe('no-store');

		// Org B workspace probed from Org A resolves exactly like a missing one...
		const crossOrg = await invokeMcp({
			workspace: ORG_B_WORKSPACE,
			body: rpc('initialize'),
			orgId: DEFAULT_ORGANIZATION_ID
		});
		expect(crossOrg.status).toBe(404);
		expect(await crossOrg.text()).toBe('Not found');
		const crossOrgPage = await invokeMcp({
			workspace: ORG_B_WORKSPACE,
			body: rpc('tools/call', { name: 'get_page', arguments: { path: 'orgb/secret' } }),
			orgId: DEFAULT_ORGANIZATION_ID
		});
		expect(crossOrgPage.status).toBe(404);
		expect(await crossOrgPage.text()).toBe('Not found');

		// ...but resolves normally under its own tenant.
		const orgBFromOrgB = await invokeMcp({
			workspace: ORG_B_WORKSPACE,
			body: rpc('tools/call', { name: 'get_page', arguments: { path: 'orgb/secret' } }),
			orgId: ORG_B_ID
		});
		expect(orgBFromOrgB.status).toBe(200);
		const orgBPayload = (await orgBFromOrgB.json()) as {
			result: { content: Array<{ text: string }> };
		};
		expect(orgBPayload.result.content[0]!.text).toContain(CANARY_ORG_B);
	});

	it('enforces the 1 MB body cap with HTTP 413', async () => {
		const huge = JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'ping',
			params: { pad: 'x'.repeat(1_200_000) }
		});
		const response = await invokeMcp({ rawBody: huge });
		expect(response.status).toBe(413);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const payload = (await response.json()) as { error?: { code?: number } };
		expect(payload.error?.code).toBe(-32600);

		// The cap is env-configurable like /_mcp.
		process.env.MCP_MAX_BODY_BYTES = '64';
		const small = await invokeMcp({ body: rpc('ping', { pad: 'y'.repeat(200) }) });
		expect(small.status).toBe(413);
	});

	it('caps JSON-RPC batches at 20 (HTTP 400 / -32600) and runs smaller batches', async () => {
		const pingBatch = (count: number) =>
			invokeMcp({
				body: Array.from({ length: count }, (_, index) => rpc('ping', undefined, index + 1))
			});
		const tooMany = await pingBatch(21);
		expect(tooMany.status).toBe(400);
		const errorPayload = (await tooMany.json()) as { error?: { code?: number; message?: string } };
		expect(errorPayload.error?.code).toBe(-32600);
		expect(errorPayload.error?.message).toContain('20');

		const empty = await invokeMcp({ body: [] });
		expect(empty.status).toBe(400);
		expect(((await empty.json()) as { error?: { code?: number } }).error?.code).toBe(-32600);

		const okBatch = await pingBatch(3);
		expect(okBatch.status).toBe(200);
		const responses = (await okBatch.json()) as Array<{ id: number }>;
		expect(responses.map((item) => item.id)).toEqual([1, 2, 3]);

		// Bounded concurrency remains functional when clamped to 1 worker.
		process.env.MCP_MAX_BATCH_CONCURRENCY = '1';
		const bounded = await pingBatch(3);
		expect(bounded.status).toBe(200);
		expect(((await bounded.json()) as unknown[]).length).toBe(3);
	});

	it('rate limits per hashed IP bucket with 429 + Retry-After and never stores raw IPs', async () => {
		process.env.MCP_IP_RATE_LIMIT_PER_MIN = '1';
		resetRouteRateLimitsForTests();
		const first = await invokeMcp({ body: rpc('ping'), client: '198.51.100.23' });
		expect(first.status).toBe(200);
		const second = await invokeMcp({ body: rpc('ping'), client: '198.51.100.23' });
		expect(second.status).toBe(429);
		expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(second.headers.get('cache-control')).toBe('no-store');
		const text = await second.text();
		expect(text).not.toContain('198.51.100.23');
		// Buckets are keyed on a digest, never the raw address.
		expect(hashClientAddress('198.51.100.23')).not.toContain('198.51.100.23');
		expect(hashClientAddress('198.51.100.23')).toMatch(/^[0-9a-f]{32}$/);
		// A different client keeps its own bucket.
		const other = await invokeMcp({ body: rpc('ping'), client: '198.51.100.24' });
		expect(other.status).toBe(200);
	});

	it('keeps /w/{ws}/mcp out of the public docs HTML cache path in hooks', async () => {
		const runHandle = async (pathname: string, cacheControl = 'no-store') => {
			const event = {
				url: new URL(pathname, 'http://localhost:3000'),
				cookies: { get: () => undefined },
				locals: { user: null, role: null, workspaceSlug: null }
			};
			return handle({
				event: event as never,
				resolve: async () => new Response('{}', { status: 200, headers: { 'Cache-Control': cacheControl } })
			} as never);
		};
		const mcpResponse = await runHandle('/w/default/mcp');
		expect(mcpResponse.headers.get('cache-control')).toBe('no-store');

		const docsResponse = await runHandle('/w/default/guides/install', '');
		expect(docsResponse.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
	});

	it('escapes untrusted page content as JSON (no executable HTML)', async () => {
		const response = await invokeMcp({
			body: rpc('tools/call', { name: 'get_page', arguments: { path: 'guides/xss' } })
		});
		expect(response.headers.get('content-type') ?? '').toContain('application/json');
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
		const payload = (await response.json()) as {
			result: { content: Array<{ text: string }> };
		};
		const text = payload.result.content[0]!.text;
		const parsed = JSON.parse(text) as { title: string; content: string };
		expect(parsed.title).toContain('<script>');
		expect(parsed.content).toContain('<script>alert("xss")</script>');
		// The payload stays a JSON string value: no unescaped HTML document is emitted.
		expect(text.trimStart().startsWith('{')).toBe(true);
		expect(text).not.toContain('<html');
	});
});
