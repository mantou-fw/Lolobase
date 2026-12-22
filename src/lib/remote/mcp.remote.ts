import { command, query } from '$app/server';
import { createMcpTokenSchema, mcpTokenIdSchema } from '#lib/domain/mcp/mcp.schema.js';
import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
import { listPublicToolCatalog } from '#lib/server/mcp/tools.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	createMcpToken,
	deleteMcpToken,
	listMcpTokens,
	revokeMcpToken
} from '#lib/server/services/mcp-token.service.js';

export const fetchMcpTokens = query(async () => {
	const actor = await assertPermission('mcp:use');
	const includeAll = hasPermission(actor.rbacRole, 'rbac:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	return listMcpTokens(actor.id, includeAll, workspace);
});

export const fetchMcpToolCatalog = query(async () => {
	await assertPermission('mcp:use');
	return listPublicToolCatalog();
});

export const createMcpTokenCommand = command(createMcpTokenSchema, async (input) => {
	const actor = await assertPermission('mcp:use');
	const created = await createMcpToken(input, actor);
	await fetchMcpTokens().refresh();
	return created;
});

export const revokeMcpTokenCommand = command(mcpTokenIdSchema, async ({ id }) => {
	const actor = await assertPermission('mcp:use');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await revokeMcpToken(id, actor, workspace);
	await fetchMcpTokens().refresh();
	return updated;
});

export const deleteMcpTokenCommand = command(mcpTokenIdSchema, async ({ id }) => {
	const actor = await assertPermission('mcp:use');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deleteMcpToken(id, actor, workspace);
	await fetchMcpTokens().refresh();
	return result;
});
