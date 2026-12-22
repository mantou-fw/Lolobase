import { describe, expect, it } from 'vitest';
import { canAccessPage, hasPermission } from './rbac.policy.js';
import type { RbacRole } from './rbac.types.js';

function makeRole(overrides: Partial<RbacRole>): RbacRole {
	return {
		id: 'rbac_role:test',
		slug: 'custom',
		name: 'Custom',
		description: '',
		permissions: ['pages:read'],
		pageRules: [],
		isSystem: false,
		createdAt: '2026-01-01T00:00:00Z',
		updatedAt: '2026-01-01T00:00:00Z',
		...overrides
	};
}

describe('RBAC policy evaluator', () => {
	it('grants super admin all global and path permissions', () => {
		const admin = makeRole({ slug: 'admin', permissions: ['rbac:manage'] });
		expect(hasPermission(admin, 'pages:delete')).toBe(true);
		expect(canAccessPage(admin, 'pages:write', 'architecture/secret')).toBe(true);
	});

	it('evaluates specificity and deny-over-allow on path rules', () => {
		const contractor = makeRole({
			slug: 'contractor',
			permissions: ['pages:read', 'pages:write'],
			pageRules: [
				{ match: 'subtree', path: 'architecture', effect: 'deny', permissions: ['pages:write'] },
				{
					match: 'exact',
					path: 'architecture/public-notes',
					effect: 'allow',
					permissions: ['pages:write']
				},
				{ match: 'subtree', path: 'private', effect: 'deny', permissions: ['pages:read'] },
				{ match: 'subtree', path: 'private', effect: 'allow', permissions: ['pages:read'] }
			]
		});

		expect(canAccessPage(contractor, 'pages:write', 'guides/start')).toBe(true);
		expect(canAccessPage(contractor, 'pages:write', 'architecture/postgresql')).toBe(false);
		expect(canAccessPage(contractor, 'pages:write', 'architecture/public-notes')).toBe(true);
		// Equal specificity: deny wins over allow
		expect(canAccessPage(contractor, 'pages:read', 'private/payroll')).toBe(false);
	});

	it('denies everything when role is null', () => {
		expect(hasPermission(null, 'pages:read')).toBe(false);
		expect(canAccessPage(null, 'pages:read', 'home')).toBe(false);
	});
});
