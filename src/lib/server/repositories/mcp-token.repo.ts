import { and, desc, eq, sql } from 'drizzle-orm';
import { resolveMcpTokenStatus } from '../../domain/mcp/mcp.schema.js';
import { MCP_SCOPES, type McpScope, type McpTokenSummary } from '../../domain/mcp/mcp.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { withTx } from '../db/client.js';
import { getDb } from '../db/bootstrap.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { isValidUuid } from '../db/record-id.js';
import { mcpTokens, workspaces, type McpTokenRow as McpTokenTableRow } from '../db/schema.js';
import { findWorkspaceScope, openWorkspaceScope } from './workspace-scope.js';

export interface McpTokenRow extends McpTokenSummary {
	tokenHash: string;
	/** Owning organization UUID (present when resolved via cross-org token hash). */
	organizationId?: string;
}

const VALID_SCOPES = new Set<string>(MCP_SCOPES);

function parseScopes(raw: unknown): McpScope[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((scope): scope is McpScope => typeof scope === 'string' && VALID_SCOPES.has(scope));
}

function mapRowToToken(row: McpTokenTableRow, workspaceSlug: string): McpTokenRow {
	const expiresAt = row.expiresAt.toISOString();
	const isRevoked = Boolean(row.isRevoked);
	return {
		id: row.id,
		name: row.name,
		tokenHash: row.tokenHash,
		keyPrefix: row.keyPrefix,
		keyTail: row.keyTail,
		workspaceId: workspaceSlug,
		ownerId: row.userId,
		ownerName: row.ownerName || 'User',
		scopes: parseScopes(row.scopes),
		expiresAt,
		lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
		isRevoked,
		status: resolveMcpTokenStatus(isRevoked, expiresAt),
		createdAt: row.createdAt.toISOString()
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
	if (!isValidUuid(input.userId)) throw new Error('User not found');
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	const [created] = await db
		.insert(mcpTokens)
		.values({
			workspaceId: wsUuid,
			userId: input.userId,
			ownerName: input.ownerName,
			name: input.name,
			tokenHash: input.tokenHash,
			keyPrefix: input.keyPrefix,
			keyTail: input.keyTail,
			scopes: [...new Set(input.scopes)],
			expiresAt: new Date(input.expiresAt),
			lastUsedAt: null,
			isRevoked: false,
			createdAt: new Date(input.createdAt)
		})
		.returning();

	if (!created) throw new Error('Failed to create MCP token');
	return mapRowToToken(created, input.workspaceId);
}

export async function listMcpTokensByUser(
	userId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<McpTokenRow[]> {
	if (!isValidUuid(userId)) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select({ token: mcpTokens, workspaceSlug: workspaces.slug })
		.from(mcpTokens)
		.innerJoin(workspaces, eq(mcpTokens.workspaceId, workspaces.id))
		.where(and(eq(mcpTokens.workspaceId, wsUuid), eq(mcpTokens.userId, userId)))
		.orderBy(desc(mcpTokens.createdAt));
	return rows.map((row) => mapRowToToken(row.token, row.workspaceSlug));
}

export async function listAllMcpTokens(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<McpTokenRow[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select({ token: mcpTokens, workspaceSlug: workspaces.slug })
		.from(mcpTokens)
		.innerJoin(workspaces, eq(mcpTokens.workspaceId, workspaces.id))
		.where(eq(mcpTokens.workspaceId, wsUuid))
		.orderBy(desc(mcpTokens.createdAt));
	return rows.map((row) => mapRowToToken(row.token, row.workspaceSlug));
}

/**
 * Bearer authentication resolves a token by its unique hash before a workspace
 * is known; the joined workspace_id/slug then scopes all subsequent queries.
 */
export async function findMcpTokenByHash(
	tokenHash: string,
	workspaceId?: string
): Promise<McpTokenRow | null> {
	if (workspaceId === undefined) {
		// Token org is unknown before authentication. Prefer the exact-hash
		// SECURITY DEFINER resolver (separated-role deployments; no GUC policy),
		// then fall back to the single-role transaction-local lookup policy.
		try {
			await getDb();
			const result = await withTx((tx) =>
				tx.execute(sql`SELECT * FROM "lolobase_resolve_mcp_token"(${tokenHash})`)
			);
			const raw = (result.rows as Array<Record<string, unknown>>)[0];
			if (!raw) return null;
			const row = raw as unknown as {
				id: string;
				workspace_id: string;
				organization_id: string;
				user_id: string;
				owner_name: string;
				name: string;
				token_hash: string;
				key_prefix: string;
				key_tail: string;
				scopes: unknown;
				expires_at: Date | string;
				last_used_at: Date | string | null;
				is_revoked: boolean;
				created_at: Date | string;
				workspace_slug: string;
			};
			const tableRow = {
				id: row.id,
				workspaceId: row.workspace_id,
				userId: row.user_id,
				ownerName: row.owner_name,
				name: row.name,
				tokenHash: row.token_hash,
				keyPrefix: row.key_prefix,
				keyTail: row.key_tail,
				scopes: row.scopes,
				expiresAt: row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at),
				lastUsedAt: row.last_used_at
					? row.last_used_at instanceof Date
						? row.last_used_at
						: new Date(row.last_used_at)
					: null,
				isRevoked: Boolean(row.is_revoked),
				createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at)
			} as McpTokenTableRow;
			return {
				...mapRowToToken(tableRow, row.workspace_slug ?? ''),
				organizationId: row.organization_id
			};
		} catch {
			// Older/single-role schema: try the transaction-local RLS policy.
		}
		try {
			const raw = await withTx(async (tx) => {
				await tx.execute(sql`SELECT set_config('app.mcp_auth', 'on', true)`);
				const result = await tx.execute(
					sql`SELECT * FROM "mcp_tokens" WHERE "token_hash" = ${tokenHash} LIMIT 1`
				);
				await tx.execute(sql`SELECT set_config('app.mcp_auth', 'off', true)`);
				return (result.rows as Array<Record<string, unknown>>)[0];
			});
			if (!raw) return null;
			const workspaceUuid = String(raw.workspace_id ?? '');
			const orgUuid = String(raw.organization_id ?? '');
			const slugRows = await runWithTenantContext(
				{ orgId: orgUuid, source: 'session' },
				() =>
					withTx(async (tx) => {
						const result = await tx.execute(
							sql`SELECT "slug" FROM "workspaces" WHERE "id" = ${workspaceUuid} LIMIT 1`
						);
						return result.rows as Array<{ slug?: string }>;
					})
			);
			const workspaceSlug = slugRows[0]?.slug ?? '';
			const row = raw as unknown as {
				id: string;
				workspace_id: string;
				organization_id: string;
				user_id: string;
				owner_name: string;
				name: string;
				token_hash: string;
				key_prefix: string;
				key_tail: string;
				scopes: unknown;
				expires_at: Date | string;
				last_used_at: Date | string | null;
				is_revoked: boolean;
				created_at: Date | string;
			};
			const tableRow = {
				id: row.id,
				workspaceId: row.workspace_id,
				userId: row.user_id,
				ownerName: row.owner_name,
				name: row.name,
				tokenHash: row.token_hash,
				keyPrefix: row.key_prefix,
				keyTail: row.key_tail,
				scopes: row.scopes,
				expiresAt: row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at),
				lastUsedAt: row.last_used_at
					? row.last_used_at instanceof Date
						? row.last_used_at
						: new Date(row.last_used_at)
					: null,
				isRevoked: Boolean(row.is_revoked),
				createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at)
			} as McpTokenTableRow;
			return {
				...mapRowToToken(tableRow, workspaceSlug),
				organizationId: row.organization_id
			};
		} catch {
			// Older schema/tests without the RLS lookup policy fall back below.
		}
	}
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(
		workspaceId ?? DEFAULT_WORKSPACE_SLUG
	);
	const conditions = [eq(mcpTokens.tokenHash, tokenHash)];
	if (workspaceId !== undefined) {
		if (!wsUuid) return null;
		conditions.push(eq(mcpTokens.workspaceId, wsUuid));
	}
	const [row] = await db
		.select({ token: mcpTokens, workspaceSlug: workspaces.slug, organizationId: workspaces.organizationId })
		.from(mcpTokens)
		.innerJoin(workspaces, eq(mcpTokens.workspaceId, workspaces.id))
		.where(and(...conditions))
		.limit(1);
	return row
		? { ...mapRowToToken(row.token, row.workspaceSlug), organizationId: row.organizationId }
		: null;
}

export async function findMcpTokenById(
	tokenId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<McpTokenRow | null> {
	if (!isValidUuid(tokenId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select({ token: mcpTokens, workspaceSlug: workspaces.slug })
		.from(mcpTokens)
		.innerJoin(workspaces, eq(mcpTokens.workspaceId, workspaces.id))
		.where(and(eq(mcpTokens.workspaceId, wsUuid), eq(mcpTokens.id, tokenId)))
		.limit(1);
	return row ? mapRowToToken(row.token, row.workspaceSlug) : null;
}

export async function touchMcpTokenLastUsed(
	tokenId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(tokenId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.update(mcpTokens)
		.set({ lastUsedAt: new Date() })
		.where(and(eq(mcpTokens.workspaceId, wsUuid), eq(mcpTokens.id, tokenId)));
}

export async function revokeMcpTokenById(
	tokenId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<McpTokenRow> {
	if (!isValidUuid(tokenId)) throw new Error('Token not found');
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const [updated] = await db
		.update(mcpTokens)
		.set({ isRevoked: true })
		.where(and(eq(mcpTokens.workspaceId, wsUuid), eq(mcpTokens.id, tokenId)))
		.returning();
	if (!updated) throw new Error('Token not found');
	return mapRowToToken(updated, workspaceId);
}

export async function deleteMcpTokenById(
	tokenId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(tokenId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(mcpTokens)
		.where(and(eq(mcpTokens.workspaceId, wsUuid), eq(mcpTokens.id, tokenId)));
}

export async function deleteMcpTokensByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(mcpTokens).where(eq(mcpTokens.workspaceId, wsUuid));
}
