import { canAccessPage, hasPermission } from '../rbac/rbac.policy.js';
import type { Permission, RbacRole } from '../rbac/rbac.types.js';

export type PageVisibilityLike = 'public' | 'workspace' | 'private' | string;

export interface AccessControlledPage {
	path: string;
	visibility: PageVisibilityLike;
	/** Draft pages are never readable by anonymous visitors. */
	publishState?: 'published' | 'draft' | string;
	status?: 'published' | 'draft' | string;
	organizationId?: string;
	workspaceId?: string;
	workspaceSlug?: string;
}

export interface ReaderScope {
	organizationId?: string;
	workspaceId?: string;
	workspaceSlug?: string;
	userId?: string;
}

export type Reader =
	| { kind: 'anonymous' }
	| ({ kind: 'internal' } & ReaderScope)
	| ({ kind: 'authenticated'; role: RbacRole | null | undefined } & ReaderScope)
	| ({
			kind: 'mcp';
			role: RbacRole | null | undefined;
			tokenScopes: readonly string[];
	  } & ReaderScope);

export const ANONYMOUS_READER: Reader = { kind: 'anonymous' };

/** Internal/authoring roles allowed to read draft pages (AMB-1 / D-20261223-07). */
export const DRAFT_READ_PERMISSIONS = ['pages:write', 'pages:review', 'pages:manage'] as const;

function isDraftPage(page: AccessControlledPage): boolean {
	return (page.publishState ?? page.status) === 'draft';
}

function canReadDraftWithRole(role: RbacRole | null | undefined): boolean {
	if (!role) return false;
	return DRAFT_READ_PERMISSIONS.some((permission) =>
		hasPermission(role, permission as Permission)
	);
}

export function anonymousReader(): Reader {
	return ANONYMOUS_READER;
}

export function internalReader(scope: ReaderScope = {}): Reader {
	return { kind: 'internal', ...scope };
}

export function authenticatedReader(
	role: RbacRole | null | undefined,
	scope: ReaderScope = {}
): Reader {
	return { kind: 'authenticated', role, ...scope };
}

export function mcpReader(
	role: RbacRole | null | undefined,
	tokenScopes: readonly string[],
	scope: ReaderScope = {}
): Reader {
	return { kind: 'mcp', role, tokenScopes: [...tokenScopes], ...scope };
}

function isPublishedPage(page: AccessControlledPage): boolean {
	const state = page.publishState ?? page.status;
	// Missing state is treated as not published for anonymous safety; internal
	// callers may still read drafts via their authenticated RBAC role.
	return state === undefined ? false : state === 'published';
}

function tenantMatches(reader: Reader, page: AccessControlledPage): boolean {
	if (reader.kind === 'anonymous') return true;
	if (reader.organizationId && page.organizationId && reader.organizationId !== page.organizationId) {
		return false;
	}
	if (reader.workspaceId && page.workspaceId && reader.workspaceId !== page.workspaceId) {
		return false;
	}
	if (reader.workspaceSlug && page.workspaceSlug && reader.workspaceSlug !== page.workspaceSlug) {
		return false;
	}
	return true;
}

function canReadWithRole(role: RbacRole | null | undefined, page: AccessControlledPage): boolean {
	if (!role) return false;
	if (!hasPermission(role, 'pages:read')) return false;
	if (isDraftPage(page) && !canReadDraftWithRole(role)) return false;
	const visibility = page.visibility;
	if (visibility !== 'public' && visibility !== 'workspace' && visibility !== 'private') {
		return false;
	}
	if (visibility === 'private' && !hasPermission(role, 'pages:manage')) return false;
	return canAccessPage(role, 'pages:read', page.path);
}

/**
 * Authoritative read policy across every channel (public HTML/Markdown/llms/
 * sitemap/search, internal UI/search/MCP, Reader Assistant and asset checks).
 *
 * - Anonymous readers only ever see published `visibility=public` pages.
 * - Authenticated workspace members require `pages:read`, pass role page_rules,
 *   and need `pages:manage` for `private` pages.
 * - Token-scoped MCP callers additionally require the `mcp:read` token scope.
 * - Tenant identifiers on the reader and page must not conflict.
 */
export function canRead(reader: Reader, page: AccessControlledPage): boolean {
	if (!page || typeof page.path !== 'string') return false;
	if (!tenantMatches(reader, page)) return false;
	if (reader.kind === 'anonymous') {
		return page.visibility === 'public' && isPublishedPage(page);
	}
	if (reader.kind === 'internal') {
		return page.visibility === 'public' || page.visibility === 'workspace';
	}
	if (reader.kind === 'mcp') {
		if (!reader.tokenScopes.includes('mcp:read')) return false;
		return canReadWithRole(reader.role, page);
	}
	return canReadWithRole(reader.role, page);
}

/**
 * Backward-compatible wrapper used by internal services. A missing role maps
 * to the internal/system reader semantics (public + workspace pages, never
 * private); a supplied role delegates to `canRead` authenticated policy.
 */
export function canViewPage(
	role: RbacRole | null | undefined,
	page: AccessControlledPage
): boolean {
	if (!role) return canRead(internalReader(), page);
	return canRead(authenticatedReader(role), page);
}
