import { describe, expect, it } from 'vitest';
import type { RbacRole } from '../rbac/rbac.types.js';
import {
	anonymousReader,
	authenticatedReader,
	canRead,
	canViewPage,
	internalReader,
	mcpReader,
	type Reader
} from './page-access.js';

function role(overrides: Partial<RbacRole> = {}): RbacRole {
	return {
		id: 'role-1',
		slug: 'viewer',
		name: 'Viewer',
		description: '',
		permissions: ['pages:read', 'mcp:use'],
		pageRules: [],
		isSystem: true,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...overrides
	};
}

const viewer = role();
const admin = role({
	slug: 'admin',
	name: 'Admin',
	permissions: ['pages:read', 'pages:manage', 'rbac:manage']
});
const restricted = role({
	slug: 'restricted',
	pageRules: [
		{ match: 'subtree', path: 'secret', effect: 'deny', permissions: ['pages:read'] }
	]
});

const publicPublished = { path: 'guide/public', visibility: 'public', publishState: 'published' };
const publicDraft = { path: 'guide/draft', visibility: 'public', publishState: 'draft' };
const workspacePublished = {
	path: 'internal/doc',
	visibility: 'workspace',
	publishState: 'published'
};
const privatePublished = {
	path: 'admin/secret',
	visibility: 'private',
	publishState: 'published'
};

describe('F3 canRead authoritative domain policy', () => {
	it('anonymous readers only read published public pages', () => {
		expect(canRead(anonymousReader(), publicPublished)).toBe(true);
		expect(canRead(anonymousReader(), publicDraft)).toBe(false);
		expect(canRead(anonymousReader(), workspacePublished)).toBe(false);
		expect(canRead(anonymousReader(), privatePublished)).toBe(false);
		expect(canRead(anonymousReader(), { path: 'x', visibility: 'public', status: 'draft' })).toBe(
			false
		);
		expect(canRead(anonymousReader(), { path: 'x', visibility: 'public' })).toBe(false);
	});

	it('authenticated members require pages:read, page rules, and pages:manage for private pages', () => {
		expect(canRead(authenticatedReader(viewer), publicPublished)).toBe(true);
		expect(canRead(authenticatedReader(viewer), workspacePublished)).toBe(true);
		expect(canRead(authenticatedReader(viewer), publicDraft)).toBe(true);
		expect(canRead(authenticatedReader(viewer), privatePublished)).toBe(false);
		expect(canRead(authenticatedReader(admin), privatePublished)).toBe(true);
		expect(canRead(authenticatedReader(null), publicPublished)).toBe(false);
		expect(canRead(authenticatedReader(role({ permissions: [] })), publicPublished)).toBe(false);
		expect(
			canRead(authenticatedReader(restricted), {
				path: 'secret/hidden',
				visibility: 'workspace',
				publishState: 'published'
			})
		).toBe(false);
		expect(
			canRead(authenticatedReader(restricted), {
				path: 'docs/hidden-guide',
				visibility: 'workspace',
				publishState: 'published'
			})
		).toBe(true);
	});

	it('MCP readers require mcp:read scope in addition to role/page policy', () => {
		expect(canRead(mcpReader(viewer, ['mcp:read']), publicPublished)).toBe(true);
		expect(canRead(mcpReader(viewer, []), publicPublished)).toBe(false);
		expect(canRead(mcpReader(viewer, ['pages:read']), publicPublished)).toBe(false);
		expect(canRead(mcpReader(viewer, ['mcp:read']), privatePublished)).toBe(false);
		expect(canRead(mcpReader(admin, ['mcp:read']), privatePublished)).toBe(true);
	});

	it('internal readers preserve trusted service semantics and tenant mismatches fail closed', () => {
		expect(canRead(internalReader(), publicPublished)).toBe(true);
		expect(canRead(internalReader(), workspacePublished)).toBe(true);
		expect(canRead(internalReader(), privatePublished)).toBe(false);

		const scopedPage = {
			...publicPublished,
			workspaceId: 'ws-a',
			organizationId: 'org-a'
		};
		const mismatchOrg: Reader = authenticatedReader(viewer, { organizationId: 'org-b' });
		const mismatchWorkspace: Reader = authenticatedReader(viewer, { workspaceId: 'ws-b' });
		const matching: Reader = authenticatedReader(viewer, {
			organizationId: 'org-a',
			workspaceId: 'ws-a'
		});
		expect(canRead(mismatchOrg, scopedPage)).toBe(false);
		expect(canRead(mismatchWorkspace, scopedPage)).toBe(false);
		expect(canRead(matching, scopedPage)).toBe(true);
	});

	it('canViewPage delegates to canRead without changing legacy internal behavior', () => {
		expect(canViewPage(null, publicPublished)).toBe(true);
		expect(canViewPage(null, workspacePublished)).toBe(true);
		expect(canViewPage(null, privatePublished)).toBe(false);
		expect(canViewPage(viewer, privatePublished)).toBe(false);
		expect(canViewPage(admin, privatePublished)).toBe(true);
		expect(canViewPage(viewer, publicDraft)).toBe(true);
	});
});
