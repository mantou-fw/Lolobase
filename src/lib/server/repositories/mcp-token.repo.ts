import { resolveMcpTokenStatus } from '../../domain/mcp/mcp.schema.js';
import { MCP_SCOPES, type McpScope, type McpTokenSummary } from '../../domain/mcp/mcp.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { entityId, toIdString, toIsoString } from '../db/record-id.js';

export interface McpTokenRow extends McpTokenSummary {
	tokenHash: string;
}

interface RawMcpTokenRecord {
	id: unknown;
	user_id: string;
	owner_name?: string;
	workspace_id?: string;
	name: string;
	token_hash: string;
	key_prefix: string;
	key_tail: string;
	scopes?: string[];
	expires_at: string;
	last_used_at?: string | null;
	is_revoked?: boolean;
	created_at?: unknown;
}

const VALID_SCOPES = new Set<string>(MCP_SCOPES);

function parseScopes(raw: unknown): McpScope[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((s): s is McpScope => typeof s === 'string' && VALID_SCOPES.has(s));
}

function mapRawToRow(raw: RawMcpTokenRecord): McpTokenRow {
	const expiresAt = toIsoString(raw.expires_at);
	const isRevoked = Boolean(raw.is_revoked);
	return {
		id: toIdString(raw.id),
		name: raw.name,
		tokenHash: raw.token_hash,
		keyPrefix: raw.key_prefix,
		keyTail: raw.key_tail,
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		ownerId: raw.user_id,
		ownerName: raw.owner_name || 'User',
		scopes: parseScopes(raw.scopes),
		expiresAt,
		lastUsedAt: raw.last_used_at ? toIsoString(raw.last_used_at) : null,
		isRevoked,
		status: resolveMcpTokenStatus(isRevoked, expiresAt),
		createdAt: toIsoString(raw.created_at)
	};
}

export function toPublicMcpToken(row: McpTokenRow): McpTokenSummary {
	return {
		id: row.id,
		name: row.name,
		keyPrefix: row.keyPrefix,
		keyTail: row.keyTail,
		workspaceId: row.workspaceId,
		ownerId: row.ownerId,
		ownerName: row.ownerName,
		scopes: row.scopes,
		expiresAt: row.expiresAt,
		lastUsedAt: row.lastUsedAt,
		isRevoked: row.isRevoked,
		status: row.status,
		createdAt: row.createdAt
	};
}

export async function insertMcpToken(input: {
	userId: string;
	ownerName: string;
	workspaceId: string;
	name: string;
	tokenHash: string;
	keyPrefix: string;
	keyTail: string;
	scopes: McpScope[];
	expiresAt: string;
	createdAt: string;
}): Promise<McpTokenRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawMcpTokenRecord[]]>(
		db,
		`CREATE mcp_token SET
			user_id = $userId,
			owner_name = $ownerName,
			workspace_id = $workspaceId,
			name = $name,
			token_hash = $tokenHash,
			key_prefix = $keyPrefix,
			key_tail = $keyTail,
			scopes = $scopes,
			expires_at = $expiresAt,
			last_used_at = NONE,
			is_revoked = false,
			created_at = $createdAt
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create MCP token');
	return mapRawToRow(created);
}

export async function listMcpTokensByUser(userId: string): Promise<McpTokenRow[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawMcpTokenRecord[]]>(
		db,
		'SELECT * FROM mcp_token WHERE user_id = $userId ORDER BY created_at DESC;',
		{ userId }
	);
	return (rows ?? []).map(mapRawToRow);
}

export async function listAllMcpTokens(): Promise<McpTokenRow[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawMcpTokenRecord[]]>(
		db,
		'SELECT * FROM mcp_token ORDER BY created_at DESC;'
	);
	return (rows ?? []).map(mapRawToRow);
}

export async function findMcpTokenByHash(tokenHash: string): Promise<McpTokenRow | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawMcpTokenRecord[]]>(
		db,
		'SELECT * FROM mcp_token WHERE token_hash = $tokenHash LIMIT 1;',
		{ tokenHash }
	);
	const first = rows?.[0];
	return first ? mapRawToRow(first) : null;
}

export async function findMcpTokenById(tokenId: string): Promise<McpTokenRow | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawMcpTokenRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('mcp_token', tokenId)
	});
	const first = rows?.[0];
	return first ? mapRawToRow(first) : null;
}

export async function touchMcpTokenLastUsed(tokenId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'UPDATE $id SET last_used_at = $now;', {
		id: entityId('mcp_token', tokenId),
		now: new Date().toISOString()
	});
}

export async function revokeMcpTokenById(tokenId: string): Promise<McpTokenRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawMcpTokenRecord[]]>(
		db,
		'UPDATE $id SET is_revoked = true RETURN AFTER;',
		{ id: entityId('mcp_token', tokenId) }
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Token not found');
	return mapRawToRow(updated);
}

export async function deleteMcpTokenById(tokenId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: entityId('mcp_token', tokenId) });
}

export async function deleteMcpTokensByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE mcp_token WHERE workspace_id = $ws;', { ws: workspaceId });
}
