import { describe, expect, it } from 'vitest';
import {
	computeExpirationIso,
	createMcpTokenSchema,
	resolveMcpTokenStatus
} from './mcp.schema.js';

describe('MCP token schema and expiration helpers', () => {
	it('computes accurate expiration timestamps for presets and custom ISO timestamps', () => {
		const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
		expect(computeExpirationIso('1h', undefined, baseMs)).toBe('2026-01-01T01:00:00.000Z');
		expect(computeExpirationIso('24h', undefined, baseMs)).toBe('2026-01-02T00:00:00.000Z');
		expect(computeExpirationIso('7d', undefined, baseMs)).toBe('2026-01-08T00:00:00.000Z');

		const customIso = '2026-06-15T12:30:00.000Z';
		expect(computeExpirationIso('custom', customIso, baseMs)).toBe(customIso);
	});

	it('rejects custom expiration timestamps in the past', () => {
		const pastIso = new Date(Date.now() - 60_000).toISOString();
		const parsed = createMcpTokenSchema.safeParse({
			name: 'Expired Test',
			workspaceId: 'default',
			scopes: ['mcp:read', 'pages:read'],
			expirationPreset: 'custom',
			customExpiresAt: pastIso
		});
		expect(parsed.success).toBe(false);
	});

	it('requires at least mcp:read or mcp:write in scopes', () => {
		const parsed = createMcpTokenSchema.safeParse({
			name: 'Missing MCP Scope',
			workspaceId: 'default',
			scopes: ['pages:read'],
			expirationPreset: '7d'
		});
		expect(parsed.success).toBe(false);
	});

	it('resolves active, expired, and revoked statuses accurately', () => {
		const now = Date.parse('2026-01-10T00:00:00.000Z');
		expect(resolveMcpTokenStatus(false, '2026-01-11T00:00:00.000Z', now)).toBe('active');
		expect(resolveMcpTokenStatus(false, '2026-01-09T23:59:59.000Z', now)).toBe('expired');
		expect(resolveMcpTokenStatus(true, '2026-01-11T00:00:00.000Z', now)).toBe('revoked');
	});
});
