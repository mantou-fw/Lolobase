import { getRequestEvent } from '$app/server';
import { normalizeSegment } from '../../domain/page/page-path.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { resolveActiveWorkspaceMembership } from '../repositories/membership.repo.js';

export const WORKSPACE_COOKIE_NAME = 'wiki_kb_workspace';

// Workspace cookies carry the normalized slug (not a database record id);
// repository lookups by slug resolve the PostgreSQL UUID internally. The
// cookie is only a hint and is validated against workspace_members on every request.

export function buildWorkspaceCookieOptions(isHttps: boolean) {
	return {
		path: '/',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure: isHttps,
		maxAge: 60 * 60 * 24 * 365
	};
}

export async function resolveActiveWorkspaceSlug(): Promise<string> {
	const event = getRequestEvent();
	if (typeof event.locals.workspaceSlug === 'string' && event.locals.workspaceSlug) {
		return event.locals.workspaceSlug;
	}
	const user = event.locals.user;
	if (!user) return DEFAULT_WORKSPACE_SLUG;

	const rawCookie = event.cookies.get(WORKSPACE_COOKIE_NAME);
	const candidate = rawCookie ? normalizeSegment(rawCookie) : '';
	const membership = await resolveActiveWorkspaceMembership(user.id, candidate);
	return membership?.workspaceSlug ?? DEFAULT_WORKSPACE_SLUG;
}

export function setActiveWorkspaceCookie(slug: string): void {
	const event = getRequestEvent();
	event.cookies.set(
		WORKSPACE_COOKIE_NAME,
		slug,
		buildWorkspaceCookieOptions(event.url.protocol === 'https:')
	);
}
