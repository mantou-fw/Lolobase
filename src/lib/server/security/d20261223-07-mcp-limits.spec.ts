import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as mcpPost, GET as mcpGet } from '../../../routes/_mcp/+server.js';
import { readLimitedBytes } from '../security/request-body.js';
import { resetRouteRateLimitsForTests } from '../security/route-limits.js';
import { createMcpToken } from '../services/mcp-token.service.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';

loadTestEnv();

const ENV_KEYS = [
	'MCP_MAX_BODY_BYTES',
	'MCP_MAX_BATCH_ITEMS',
	'MCP_MAX_BATCH_CONCURRENCY',
	'MCP_TOKEN_RATE_LIMIT_PER_MIN',
	'MCP_IP_RATE_LIMIT_PER_MIN'
] as const;

describe.skipIf(!hasTestDatabaseUrl())('D-20261223-07 MCP and upload bounds (NEG-04 / R-12)', () => {
	let token = '';
	const previousEnv: Record<string, string | undefined> = {};

	beforeAll(async () => {
		await resetTestDatabase();
		const admin = await signupNativeUser({
			email: 'd07-mcp@local.kb',
			name: 'D07 MCP Admin',
			password: 'password123',
			role: 'admin',
			avatarColor: '#6366f1'
		});
		const issued = await createMcpToken(
			{
				name: 'D07 Bounds Token',
				workspaceId: 'default',
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: admin.user.id, name: admin.user.name, role: 'admin' }
		);
		token = issued.plaintextToken;
	});

	afterEach(() => {
		resetRouteRateLimitsForTests();
		for (const key of ENV_KEYS) {
			if (previousEnv[key] === undefined) delete process.env[key];
			else process.env[key] = previousEnv[key];
		}
	});

	afterAll(async () => {
		resetRouteRateLimitsForTests();
		await closeTestDatabase();
	});

	function rememberEnv() {
		for (const key of ENV_KEYS) {
			if (!(key in previousEnv)) previousEnv[key] = process.env[key];
		}
	}

	function post(body: BodyInit | undefined, headers: Record<string, string> = {}) {
		const request = new Request('https://docs.example/_mcp', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: `Bearer ${token}`,
				...headers
			},
			body
		});
		return mcpPost({
			request,
			getClientAddress: () => '203.0.113.10'
		} as never);
	}

	it('rejects bodies over the env-configurable 1 MB default cap with 413', async () => {
		rememberEnv();
		resetRouteRateLimitsForTests();
		const huge = JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'ping',
			params: { pad: 'x'.repeat(1_200_000) }
		});
		const res = await post(huge);
		expect(res.status).toBe(413);
		const json = (await res.json()) as { error?: { code?: number } };
		expect(json.error?.code).toBe(-32600);

		process.env.MCP_MAX_BODY_BYTES = '4096';
		resetRouteRateLimitsForTests();
		const smallCap = await post(
			JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'y'.repeat(5000) } })
		);
		expect(smallCap.status).toBe(413);
	});

	it('bounds JSON-RPC batch size to env-configurable default 20 and executes bounded batches', async () => {
		rememberEnv();
		resetRouteRateLimitsForTests();
		const pingBatch = (count: number) =>
			post(
				JSON.stringify(
					Array.from({ length: count }, (_, index) => ({
						jsonrpc: '2.0',
						id: index + 1,
						method: 'ping'
					}))
				)
			);
		const tooMany = await pingBatch(21);
		expect(tooMany.status).toBe(400);
		const errorJson = (await tooMany.json()) as { error?: { code?: number; message?: string } };
		expect(errorJson.error?.code).toBe(-32600);
		expect(errorJson.error?.message).toContain('20');

		resetRouteRateLimitsForTests();
		const okBatch = await pingBatch(20);
		expect(okBatch.status).toBe(200);
		const responses = (await okBatch.json()) as Array<{ id: number; result?: unknown }>;
		expect(responses).toHaveLength(20);
		expect(responses.map((item) => item.id)).toEqual(
			Array.from({ length: 20 }, (_, index) => index + 1)
		);

		resetRouteRateLimitsForTests();
		process.env.MCP_MAX_BATCH_ITEMS = '2';
		const configurable = await pingBatch(3);
		expect(configurable.status).toBe(400);

		resetRouteRateLimitsForTests();
		process.env.MCP_MAX_BATCH_ITEMS = '20';
		process.env.MCP_MAX_BATCH_CONCURRENCY = '1';
		const bounded = await pingBatch(3);
		expect(bounded.status).toBe(200);
		expect(((await bounded.json()) as unknown[]).length).toBe(3);
	});

	it('rate limits authenticated requests per token (120/min default) with 429 + Retry-After', async () => {
		rememberEnv();
		resetRouteRateLimitsForTests();
		process.env.MCP_TOKEN_RATE_LIMIT_PER_MIN = '2';
		const ping = () => post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }));
		expect((await ping()).status).toBe(200);
		expect((await ping()).status).toBe(200);
		const limited = await ping();
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(limited.headers.get('cache-control')).toBe('private, no-store');
	});

	it('rate limits invalid/missing token requests per hashed IP bucket (60/min default) and returns 401 for auth failures', async () => {
		rememberEnv();
		resetRouteRateLimitsForTests();
		process.env.MCP_IP_RATE_LIMIT_PER_MIN = '1';
		const invalidRequest = () =>
			mcpPost({
				request: new Request('https://docs.example/_mcp', {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						authorization: 'Bearer wkb_invalid'
					},
					body: '{"jsonrpc":"2.0","id":1,"method":"ping"}'
				}),
				getClientAddress: () => '203.0.113.99'
			} as never);
		const first = await invalidRequest();
		expect(first.status).toBe(401);
		const second = await invalidRequest();
		expect(second.status).toBe(429);
		expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0);

		// Missing token is also 401 (fresh IP bucket after reset).
		resetRouteRateLimitsForTests();
		delete process.env.MCP_IP_RATE_LIMIT_PER_MIN;
		const missing = await mcpPost({
			request: new Request('https://docs.example/_mcp', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{"jsonrpc":"2.0","id":1,"method":"ping"}'
			}),
			getClientAddress: () => '203.0.113.100'
		} as never);
		expect(missing.status).toBe(401);
	});

	it('returns 401 for expired and revoked bearer tokens', async () => {
		rememberEnv();
		resetRouteRateLimitsForTests();
		await getPool().query(
			`UPDATE mcp_tokens SET expires_at = now() - interval '1 hour' WHERE token_hash = encode(digest($1, 'sha256'), 'hex')`,
			[token]
		);
		const expired = await mcpGet({
			request: new Request('https://docs.example/_mcp', {
				headers: { authorization: `Bearer ${token}` }
			}),
			getClientAddress: () => '203.0.113.101'
		} as never);
		expect(expired.status).toBe(401);

		await getPool().query(
			`UPDATE mcp_tokens SET expires_at = now() + interval '1 hour', is_revoked = true WHERE token_hash = encode(digest($1, 'sha256'), 'hex')`,
			[token]
		);
		resetRouteRateLimitsForTests();
		const revoked = await mcpGet({
			request: new Request('https://docs.example/_mcp', {
				headers: { authorization: `Bearer ${token}` }
			}),
			getClientAddress: () => '203.0.113.102'
		} as never);
		expect(revoked.status).toBe(401);
	});

	it('readLimitedBytes rejects declared oversized bodies early and streamed oversized bodies with 413', async () => {
		const declared = new Request('https://docs.example/upload', {
			method: 'PUT',
			headers: { 'content-length': '100' },
			body: new Uint8Array(5)
		});
		const declaredResult = await readLimitedBytes(declared, 10);
		expect(declaredResult).toMatchObject({ ok: false, status: 413 });

		let produced = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (produced >= 100) {
					controller.close();
					return;
				}
				produced += 8;
				controller.enqueue(new Uint8Array(8));
			}
		});
		const streamed = new Request('https://docs.example/upload', {
			method: 'PUT',
			body: stream,
			duplex: 'half'
		} as RequestInit);
		const streamedResult = await readLimitedBytes(streamed, 20);
		expect(streamedResult).toMatchObject({ ok: false, status: 413 });
		expect(produced).toBeLessThan(40);

		const ok = new Request('https://docs.example/upload', {
			method: 'PUT',
			body: new Uint8Array([1, 2, 3, 4])
		});
		const okResult = await readLimitedBytes(ok, 10);
		expect(okResult.ok).toBe(true);
		if (okResult.ok) expect([...okResult.bytes]).toEqual([1, 2, 3, 4]);
	});
});
