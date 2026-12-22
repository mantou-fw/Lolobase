import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { signupNativeUser } from './user.repo.js';
import { insertWorkspace } from './workspace.repo.js';
import {
	deleteMcpTokenById,
	deleteMcpTokensByWorkspace,
	findMcpTokenByHash,
	findMcpTokenById,
	insertMcpToken,
	listAllMcpTokens,
	listMcpTokensByUser,
	revokeMcpTokenById,
	toPublicMcpToken,
	touchMcpTokenLastUsed
} from './mcp-token.repo.js';

loadTestEnv();

function sha256(value: string): string {
	return createHash('sha256').update(value, 'utf8').digest('hex');
}

describe.skipIf(!hasTestDatabaseUrl())('mcp-token.repo (PostgreSQL)', () => {
	let userId = '';
	const createdAt = new Date().toISOString();
	const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

	beforeAll(async () => {
		await resetTestDatabase();
		const user = await signupNativeUser({
			email: 'mcp-owner@local.kb',
			name: 'MCP Owner',
			password: 'password123',
			role: 'admin',
			avatarColor: '#6366f1'
		});
		userId = user.user.id;
		await insertWorkspace({
			slug: 'p0c-mcp-other',
			name: 'P0C MCP Other',
			description: '',
			icon: '🔐',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: createdAt
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('stores token hashes, scopes workspace queries, and exposes no secret hash publicly', async () => {
		const tokenHash = sha256('wkb_test_token_default');
		const created = await insertMcpToken({
			userId,
			ownerName: 'MCP Owner',
			workspaceId: 'default',
			name: 'Default Agent',
			tokenHash,
			keyPrefix: 'wkb_test',
			keyTail: 'ault',
			scopes: ['mcp:read', 'pages:read'],
			expiresAt,
			createdAt
		});
		expect(isValidUuid(created.id)).toBe(true);
		expect(created.workspaceId).toBe('default');
		expect(created.ownerId).toBe(userId);
		expect(created.tokenHash).toBe(tokenHash);
		expect(created.isRevoked).toBe(false);
		expect(created.status).toBe('active');
		expect(created.lastUsedAt).toBeNull();
		expect(JSON.stringify(toPublicMcpToken(created))).not.toContain(tokenHash);

		const dbRow = await getPool().query<{
			workspace_id: string;
			token_hash: string;
		}>(`SELECT workspace_id, token_hash FROM mcp_tokens WHERE id = $1`, [created.id]);
		expect(dbRow.rows[0]?.token_hash).toBe(tokenHash);
		expect(dbRow.rows[0]?.workspace_id).not.toBe('default');

		const byHash = await findMcpTokenByHash(tokenHash);
		expect(byHash?.id).toBe(created.id);
		expect(byHash?.workspaceId).toBe('default');
		expect((await findMcpTokenByHash(tokenHash, 'default'))?.id).toBe(created.id);
		expect(await findMcpTokenByHash(tokenHash, 'p0c-mcp-other')).toBeNull();
		expect(await findMcpTokenByHash(sha256('unknown'))).toBeNull();

		const byId = await findMcpTokenById(created.id, 'default');
		expect(byId?.id).toBe(created.id);
		expect(await findMcpTokenById(created.id, 'p0c-mcp-other')).toBeNull();
		expect(await findMcpTokenById('not-a-uuid', 'default')).toBeNull();

		const listedForUser = await listMcpTokensByUser(userId, 'default');
		expect(listedForUser.map((token) => token.id)).toContain(created.id);
		expect(await listMcpTokensByUser(userId, 'p0c-mcp-other')).toEqual([]);
		expect(await listAllMcpTokens('default')).toHaveLength(1);
		expect(await listAllMcpTokens('p0c-mcp-other')).toEqual([]);
	});

	it('isolates tokens by workspace, touches last_used_at, revokes, and deletes scoped', async () => {
		const otherHash = sha256('wkb_test_token_other');
		const other = await insertMcpToken({
			userId,
			ownerName: 'MCP Owner',
			workspaceId: 'p0c-mcp-other',
			name: 'Other Agent',
			tokenHash: otherHash,
			keyPrefix: 'wkb_test',
			keyTail: 'ther',
			scopes: ['mcp:read'],
			expiresAt,
			createdAt: new Date(Date.now() + 1000).toISOString()
		});
		expect(other.workspaceId).toBe('p0c-mcp-other');

		const defaults = await listAllMcpTokens('default');
		const others = await listAllMcpTokens('p0c-mcp-other');
		expect(defaults.map((token) => token.name)).toEqual(['Default Agent']);
		expect(others.map((token) => token.name)).toEqual(['Other Agent']);

		// Cross-workspace mutations/reads are blocked.
		expect(await findMcpTokenById(other.id, 'default')).toBeNull();
		await expect(revokeMcpTokenById(other.id, 'default')).rejects.toThrow(/Token not found/);
		await touchMcpTokenLastUsed(other.id, 'default');
		expect((await findMcpTokenById(other.id, 'p0c-mcp-other'))?.lastUsedAt).toBeNull();
		await deleteMcpTokenById(other.id, 'default');
		expect(await findMcpTokenById(other.id, 'p0c-mcp-other')).not.toBeNull();

		await touchMcpTokenLastUsed(other.id, 'p0c-mcp-other');
		expect((await findMcpTokenById(other.id, 'p0c-mcp-other'))?.lastUsedAt).not.toBeNull();

		const revoked = await revokeMcpTokenById(other.id, 'p0c-mcp-other');
		expect(revoked.isRevoked).toBe(true);
		expect(revoked.status).toBe('revoked');

		await deleteMcpTokenById(other.id, 'p0c-mcp-other');
		expect(await findMcpTokenById(other.id, 'p0c-mcp-other')).toBeNull();

		const third = await insertMcpToken({
			userId,
			ownerName: 'MCP Owner',
			workspaceId: 'p0c-mcp-other',
			name: 'Delete By Workspace',
			tokenHash: sha256('wkb_test_token_third'),
			keyPrefix: 'wkb_test',
			keyTail: 'hird',
			scopes: ['mcp:read'],
			expiresAt,
			createdAt
		});
		await deleteMcpTokensByWorkspace('p0c-mcp-other');
		expect(await listAllMcpTokens('p0c-mcp-other')).toEqual([]);
		expect(await findMcpTokenById(third.id, 'p0c-mcp-other')).toBeNull();
		// Default workspace token remains intact.
		expect(await listAllMcpTokens('default')).toHaveLength(1);

		await expect(
			insertMcpToken({
				userId: 'not-a-uuid',
				ownerName: 'Bad',
				workspaceId: 'default',
				name: 'Bad',
				tokenHash: sha256('bad'),
				keyPrefix: 'wkb_bad',
				keyTail: 'bad!',
				scopes: ['mcp:read'],
				expiresAt,
				createdAt
			})
		).rejects.toThrow(/User not found/);
	});
});
