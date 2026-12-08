import { z } from 'zod';
import { workspaceSlugSchema } from '../workspace/workspace.schema.js';
import {
	MCP_SCOPES,
	TOKEN_EXPIRATION_OPTIONS,
	TOKEN_EXPIRATION_PRESETS,
	type McpTokenStatus,
	type TokenExpirationPreset
} from './mcp.types.js';

export const mcpScopeSchema = z.enum(MCP_SCOPES);
export const tokenExpirationPresetSchema = z.enum(TOKEN_EXPIRATION_PRESETS);

export const createMcpTokenSchema = z
	.object({
		name: z.string().trim().min(2, 'Token name must be at least 2 characters').max(80),
		workspaceId: workspaceSlugSchema.optional().default('default'),
		scopes: z
			.array(mcpScopeSchema)
			.min(1, 'Select at least one scope')
			.refine(
				(scopes) => scopes.includes('mcp:read') || scopes.includes('mcp:write'),
				'Token must include at least mcp:read or mcp:write'
			),
		expirationPreset: tokenExpirationPresetSchema.default('30d'),
		customExpiresAt: z.string().trim().optional().default('')
	})
	.superRefine((data, ctx) => {
		if (data.expirationPreset !== 'custom') return;
		const parsed = Date.parse(data.customExpiresAt);
		if (Number.isNaN(parsed)) {
			ctx.addIssue({
				code: 'custom',
				path: ['customExpiresAt'],
				message: 'Provide a valid custom expiration date and time'
			});
			return;
		}
		if (parsed <= Date.now() + 60_000) {
			ctx.addIssue({
				code: 'custom',
				path: ['customExpiresAt'],
				message: 'Expiration time must be at least 1 minute in the future'
			});
		}
	});

export const mcpTokenIdSchema = z.object({
	id: z.string().trim().min(1, 'Token ID is required')
});

export function computeExpirationIso(
	preset: TokenExpirationPreset,
	customExpiresAt = '',
	nowMs = Date.now()
): string {
	if (preset === 'custom') {
		const parsed = Date.parse(customExpiresAt);
		if (Number.isNaN(parsed) || parsed <= nowMs) {
			throw new Error('Custom expiration date must be in the future');
		}
		return new Date(parsed).toISOString();
	}

	const option = TOKEN_EXPIRATION_OPTIONS.find((item) => item.value === preset);
	const durationMs = option?.durationMs ?? 30 * 24 * 60 * 60 * 1000;
	return new Date(nowMs + durationMs).toISOString();
}

export function resolveMcpTokenStatus(
	isRevoked: boolean,
	expiresAt: string,
	nowMs = Date.now()
): McpTokenStatus {
	if (isRevoked) return 'revoked';
	const expMs = Date.parse(expiresAt);
	if (Number.isNaN(expMs) || expMs <= nowMs) return 'expired';
	return 'active';
}

export type CreateMcpTokenInput = z.infer<typeof createMcpTokenSchema>;
