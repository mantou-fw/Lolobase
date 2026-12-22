import { canAccessPage, hasPermission } from '../rbac/rbac.policy.js';
import type { RbacRole } from '../rbac/rbac.types.js';

export type PageVisibilityLike = 'public' | 'workspace' | 'private' | string;

export interface AccessControlledPage {
	path: string;
	visibility: PageVisibilityLike;
}

/**
 * Central read-access policy shared by page, search, tag, graph and MCP entry points.
 *
 * - Anonymous/internal callers may only see public/workspace pages.
 * - `private` pages require `pages:manage` in the caller's workspace role.
 * - Role pageRules are always evaluated for the `pages:read` permission when a role is supplied.
 */
export function canViewPage(
	role: RbacRole | null | undefined,
	page: AccessControlledPage
): boolean {
	if (page.visibility !== 'public' && page.visibility !== 'workspace' && page.visibility !== 'private') {
		return false;
	}
	if (page.visibility === 'private') {
		if (!role || !hasPermission(role, 'pages:manage')) return false;
	}
	if (role && !canAccessPage(role, 'pages:read', page.path)) return false;
	return true;
}
