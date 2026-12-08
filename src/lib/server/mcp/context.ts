import type { McpScope, McpToolDescriptor } from '../../domain/mcp/mcp.types.js';
import { hasPermission } from '../../domain/rbac/rbac.policy.js';
import type { Permission } from '../../domain/rbac/rbac.types.js';
import type { AuthenticatedMcpContext } from '../services/mcp-token.service.js';

export class McpToolError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'McpToolError';
	}
}

export interface RegisteredMcpTool extends McpToolDescriptor {
	requiredPermissions: Permission[];
	execute: (ctx: AuthenticatedMcpContext, args: Record<string, unknown>) => Promise<unknown>;
}

export function hasAllTokenScopes(
	ctx: AuthenticatedMcpContext,
	scopes: McpScope[]
): boolean {
	return scopes.every((scope) => ctx.token.scopes.includes(scope));
}

export function mayCallMcpTool(
	ctx: AuthenticatedMcpContext,
	tool: RegisteredMcpTool
): boolean {
	if (!hasAllTokenScopes(ctx, tool.requiredScopes)) return false;
	return tool.requiredPermissions.every((perm) => hasPermission(ctx.role, perm));
}
