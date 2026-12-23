import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getBetterAuth, resetBetterAuthForTests } from '../auth.js';
import { getAuthPool, getPool } from '../db/client.js';
import { createMigrationPool } from '../db/bootstrap.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	registerNativeUser,
	signinNativeUser
} from '../repositories/user.repo.js';
import { verifyNativePassword } from '../security/password.js';

loadTestEnv();

const BASE_URL = 'http://localhost:3000/_api/auth';
let legacyUserId = '';

function authRequest(
	path: string,
	options: { method?: string; body?: unknown; cookie?: string; origin?: string } = {}
): Request {
	const headers: Record<string, string> = {
		origin: options.origin ?? 'http://localhost:3000'
	};
	if (options.body !== undefined) headers['content-type'] = 'application/json';
	if (options.cookie) headers.cookie = options.cookie;
	return new Request(`${BASE_URL}${path}`, {
		method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
		headers,
		...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
	});
}

function cookieFrom(response: Response): string {
	const raw = response.headers.get('set-cookie') ?? '';
	return raw.split(';')[0] ?? '';
}

describe.skipIf(!hasTestDatabaseUrl())('E16 Better Auth + organization integration', () => {
	beforeAll(async () => {
		await resetTestDatabase();
		resetBetterAuthForTests();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('preserves legacy native scrypt users and lets them sign in through Better Auth', async () => {
		const legacy = await registerNativeUser({
			email: 'legacy@example.com',
			name: 'Legacy Admin',
			password: 'password123',
			avatarColor: '#6366f1'
		});
		expect(legacy.user.role).toBe('admin');
		legacyUserId = legacy.user.id;

		const dbUser = await getAuthPool().query<{ password_hash: string; role: string }>(
			'SELECT password_hash, role FROM users WHERE id = $1',
			[legacy.user.id]
		);
		expect(dbUser.rows[0]?.password_hash).toMatch(/^scrypt\$/);
		expect(await verifyNativePassword('password123', dbUser.rows[0]?.password_hash)).toBe(true);

		const account = await getAuthPool().query<{ provider_id: string; password: string }>(
			'SELECT provider_id, password FROM account WHERE user_id = $1',
			[legacy.user.id]
		);
		expect(account.rows[0]?.provider_id).toBe('credential');
		expect(account.rows[0]?.password).toBe(dbUser.rows[0]?.password_hash);

		const member = await getPool().query<{ role: string; slug: string }>(
			`SELECT m.role, o.slug FROM member m
			 JOIN organizations o ON o.id = m.organization_id
			 WHERE m.user_id = $1`,
			[legacy.user.id]
		);
		expect(member.rows[0]).toEqual({ role: 'owner', slug: 'default' });

		const response = await getBetterAuth().handler(
			authRequest('/sign-in/email', {
				body: { email: 'legacy@example.com', password: 'password123' }
			})
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			user: { id: string; email: string };
		};
		expect(body.user.id).toBe(legacy.user.id);
		expect(cookieFrom(response)).toContain('better-auth.session_token');

		const sessionResponse = await getBetterAuth().handler(
			authRequest('/get-session', { cookie: cookieFrom(response) })
		);
		expect(sessionResponse.status).toBe(200);
		const session = (await sessionResponse.json()) as {
			user: { id: string; email: string } & Record<string, unknown>;
		};
		expect(session.user.id).toBe(legacy.user.id);
		expect(JSON.stringify(session)).not.toContain('password');
		expect(JSON.stringify(session)).not.toContain('scrypt');
	});

	it('signs up a Better Auth user with scrypt hashing and provisions tenant membership', async () => {
		const response = await getBetterAuth().handler(
			authRequest('/sign-up/email', {
				body: {
					email: 'better@example.com',
					name: 'Better User',
					password: 'password456'
				}
			})
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { user: { id: string; email: string } };
		const userId = body.user.id;
		expect(userId).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
		);

		const account = await getAuthPool().query<{ password: string }>(
			`SELECT password FROM account WHERE user_id = $1 AND provider_id = 'credential'`,
			[userId]
		);
		expect(account.rows[0]?.password).toMatch(/^scrypt\$/);
		expect(await verifyNativePassword('password456', account.rows[0]?.password)).toBe(true);

		const membership = await getPool().query<{ slug: string }>(
			`SELECT r.slug FROM workspace_members wm
			 JOIN roles r ON r.id = wm.role_id
			 JOIN workspaces w ON w.id = wm.workspace_id
			 WHERE wm.user_id = $1 AND w.slug = 'default'`,
			[userId]
		);
		expect(membership.rows[0]?.slug).toBe('editor');

		const member = await getPool().query<{ role: string }>(
			`SELECT m.role FROM member m
			 JOIN organizations o ON o.id = m.organization_id
			 WHERE m.user_id = $1 AND o.slug = 'default'`,
			[userId]
		);
		expect(member.rows[0]?.role).toBe('member');

		// Native login also works for a Better Auth-created user.
		const nativeSignIn = await signinNativeUser('better@example.com', 'password456');
		expect(nativeSignIn.user.id).toBe(userId);
	});

	it('supports the organization plugin create/list endpoints and persists org members', async () => {
		const signIn = await getBetterAuth().handler(
			authRequest('/sign-in/email', {
				body: { email: 'legacy@example.com', password: 'password123' }
			})
		);
		const cookie = cookieFrom(signIn);

		const create = await getBetterAuth().handler(
			authRequest('/organization/create', {
				cookie,
				body: { name: 'Org Two', slug: 'org-two' }
			})
		);
		expect(create.status).toBe(200);
		const created = (await create.json()) as { id: string; slug: string };
		expect(created.slug).toBe('org-two');

		const list = await getBetterAuth().handler(
			authRequest('/organization/list', { cookie })
		);
		expect(list.status).toBe(200);
		const organizations = (await list.json()) as Array<{ slug: string; id: string }>;
		expect(organizations.map((org) => org.slug)).toContain('org-two');

		const member = await getAuthPool().query<{ role: string }>(
			`SELECT role FROM member WHERE organization_id = $1 AND user_id = $2`,
			[created.id, legacyUserId]
		);
		expect(member.rows[0]?.role).toBe('owner');
	});

	it('keeps organization_id columns/triggers and migration backfill idempotent', async () => {
		const workspaceRow = await getPool().query<{ organization_id: string }>(
			`SELECT organization_id FROM workspaces WHERE slug = 'default'`
		);
		expect(workspaceRow.rows[0]?.organization_id).toBe(
			'00000000-0000-4000-8000-000000000001'
		);

		const tenantColumns = await getPool().query<{ table_name: string }>(
			`SELECT table_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND column_name = 'organization_id'
			 ORDER BY table_name`
		);
		const names = tenantColumns.rows.map((row) => row.table_name);
		for (const table of [
			'workspaces',
			'pages',
			'mcp_tokens',
			'assets',
			'doc_chunks',
			'docs_events',
			'roles',
			'workspace_members'
		]) {
			expect(names, table).toContain(table);
		}

		// Re-running the migration SQL must be safe (idempotent).
		const migration = await readFile(
			path.resolve('drizzle/0010_phase0_e16_multitenant_auth.sql'),
			'utf8'
		);
		const migrationPool = createMigrationPool();
		try {
			await migrationPool.query(migration);
		} finally {
			await migrationPool.end().catch(() => undefined);
		}
		const afterRerun = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM organizations WHERE slug = 'default'`
		);
		expect(afterRerun.rows[0]?.count).toBe(1);
	});
});
