import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PublicUser } from '../../domain/auth/auth.types.js';
import { computeExpirationIso, type CreateMcpTokenInput } from '../../domain/mcp/mcp.schema.js';
import type { McpCreatedTokenResult, McpTokenSummary } from '../../domain/mcp/mcp.types.js';
import { hasPermission } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	deleteMcpTokenById,
	findMcpTokenByHash,
	findMcpTokenById,
	insertMcpToken,
	listAllMcpTokens,
	listMcpTokensByUser,
	revokeMcpTokenById,
	toPublicMcpToken,
	touchMcpTokenLastUsed
} from '../repositories/mcp-token.repo.js';
import { findUserWorkspaceMembership } from '../repositories/membership.repo.js';
import { findPublicUserById } from '../repositories/user.repo.js';
import { findWorkspaceBySlug } from '../repositories/workspace.repo.js';
import { withTx } from '../db/client.js';
import { runWithTenantContext } from '../db/tenant-context.js';

export interface McpActorInput {
	id: string;
	name: string;
	role: string;
	rbacRole?: RbacRole;
}

export interface AuthenticatedMcpContext {
	token: McpTokenSummary;
	user: PublicUser;
	role: RbacRole;
	workspaceId: string;
	/** Owning organization UUID; used for tenant-scoped MCP queries. */
	organizationId: string;
}

export interface McpAuthFailure {
	ok: false;
	status: 401;
	message: string;
}

export interface McpAuthSuccess {
	ok: true;
	context: AuthenticatedMcpContext;
}

export type McpAuthOutcome = McpAuthSuccess | McpAuthFailure;

export function hashMcpToken(plaintext: string): string {
	return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

function generatePlaintextMcpToken(): string {
	return `wkb_${randomBytes(24).toString('hex')}`;
}

function safeHashEqual(leftHex: string, rightHex: string): boolean {
	const a = Buffer.from(leftHex, 'utf8');
	const b = Buffer.from(rightHex, 'utf8');
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

export async function createMcpToken(
	input: CreateMcpTokenInput,
	actor: McpActorInput
): Promise<McpCreatedTokenResult> {
	const workspace = await findWorkspaceBySlug(input.workspaceId);
	if (!workspace) {
		throw new Error(`Workspace "${input.workspaceId}" does not exist`);
	}

	const membership = await findUserWorkspaceMembership(actor.id, workspace.slug);
	if (!membership) {
		throw new Error(`You do not have access to workspace "${workspace.slug}"`);
	}
	if (!hasPermission(membership.role, 'mcp:use')) {
		throw new Error(`Missing required permission in workspace "${workspace.slug}": mcp:use`);
	}

	const plaintextToken = generatePlaintextMcpToken();
	const tokenHash = hashMcpToken(plaintextToken);
	const keyPrefix = plaintextToken.slice(0, 8);
	const keyTail = plaintextToken.slice(-4);
	const expiresAt = computeExpirationIso(input.expirationPreset, input.customExpiresAt);
	const uniqueScopes = [...new Set(input.scopes)];

	const created = await insertMcpToken({
		userId: actor.id,
		ownerName: actor.name,
		workspaceId: workspace.slug,
		name: input.name,
		tokenHash,
		keyPrefix,
		keyTail,
		scopes: uniqueScopes,
		expiresAt,
		createdAt: new Date().toISOString()
	});

	return {
		token: toPublicMcpToken(created),
		plaintextToken
	};
}

export async function listMcpTokens(
	userId: string,
	includeAllForAdmin = false,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<McpTokenSummary[]> {
	const rows = includeAllForAdmin
		? await listAllMcpTokens(workspaceId)
		: await listMcpTokensByUser(userId, workspaceId);
	return rows.map(toPublicMcpToken);
}

export async function revokeMcpToken(
	tokenId: string,
	actor: McpActorInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<McpTokenSummary> {
	const existing = await findMcpTokenById(tokenId, workspaceId);
	if (!existing) throw new Error('Token not found');

	const isAdmin = hasPermission(actor.rbacRole, 'rbac:manage');
	if (!isAdmin && existing.ownerId !== actor.id) {
		throw new Error('You can only revoke your own tokens');
	}

	const updated = await revokeMcpTokenById(existing.id, existing.workspaceId);
	return toPublicMcpToken(updated);
}

export async function deleteMcpToken(
	tokenId: string,
	actor: McpActorInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	const existing = await findMcpTokenById(tokenId, workspaceId);
	if (!existing) throw new Error('Token not found');

	const isAdmin = hasPermission(actor.rbacRole, 'rbac:manage');
	if (!isAdmin && existing.ownerId !== actor.id) {
		throw new Error('You can only delete your own tokens');
	}

	await deleteMcpTokenById(existing.id, existing.workspaceId);
	return { deletedId: existing.id };
}

export async function authenticateMcpBearerToken(
	authorizationHeader: string | null,
	nowMs = Date.now()
): Promise<McpAuthOutcome> {
	if (!authorizationHeader) {
		return { ok: false, status: 401, message: 'Missing Authorization: Bearer <token> header' };
	}

	const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
	const rawToken = match?.[1]?.trim();
	if (!rawToken || !rawToken.startsWith('wkb_')) {
		return { ok: false, status: 401, message: 'Invalid bearer token format' };
	}

	const candidateHash = hashMcpToken(rawToken);
	const row = await findMcpTokenByHash(candidateHash);
	if (!row || !safeHashEqual(row.tokenHash, candidateHash)) {
		return { ok: false, status: 401, message: 'Invalid MCP token' };
	}

	if (row.isRevoked) {
		return { ok: false, status: 401, message: 'MCP token has been revoked' };
	}

	const expiresMs = Date.parse(row.expiresAt);
	if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
		return { ok: false, status: 401, message: 'MCP token has expired' };
	}

	const organizationId = row.organizationId ?? '';
	if (!organizationId) {
		return { ok: false, status: 401, message: 'Invalid MCP token' };
	}
	return runWithTenantContext({ orgId: organizationId, source: 'session' }, () =>
		withTx(async () => {
			const user = await findPublicUserById(row.ownerId);
			if (!user) {
				return {
					ok: false as const,
					status: 401 as const,
					message: 'Token owner account no longer exists'
				};
			}

			// Token execution is bound to the token's workspace and requires the owner
			// to still hold an active org member + workspace membership with mcp:use.
			const membership = await findUserWorkspaceMembership(row.ownerId, row.workspaceId);
			if (!membership) {
				return {
					ok: false as const,
					status: 401 as const,
					message: 'Token owner is no longer a member of the token workspace'
				};
			}
			const role = membership.role;
			if (!hasPermission(role, 'mcp:use')) {
				return {
					ok: false as const,
					status: 401 as const,
					message: 'Token owner lacks mcp:use permission'
				};
			}

			await touchMcpTokenLastUsed(row.id, row.workspaceId);

			return {
				ok: true as const,
				context: {
					token: toPublicMcpToken(row),
					user,
					role,
					workspaceId: row.workspaceId,
					organizationId
				}
			};
		})
	);
}
