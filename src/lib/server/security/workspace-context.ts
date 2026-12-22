import { getRequestEvent } from '$app/server';
import { normalizeSegment } from '../../domain/page/page-path.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { findWorkspaceBySlug } from '../repositories/workspace.repo.js';

export const WORKSPACE_COOKIE_NAME = 'wiki_kb_workspace';

// Workspace cookies carry the normalized slug (not a database record id);
// repository lookups by slug resolve the PostgreSQL UUID internally.

export async function resolveActiveWorkspaceSlug(): Promise<string> {
	const event = getRequestEvent();
	const rawCookie = event.cookies.get(WORKSPACE_COOKIE_NAME);
	const candidate = rawCookie ? normalizeSegment(rawCookie) : '';
	if (!candidate || candidate === DEFAULT_WORKSPACE_SLUG) {
		return DEFAULT_WORKSPACE_SLUG;
	}

	const existing = await findWorkspaceBySlug(candidate);
	return existing ? existing.slug : DEFAULT_WORKSPACE_SLUG;
}

export function setActiveWorkspaceCookie(slug: string): void {
	const event = getRequestEvent();
	event.cookies.set(WORKSPACE_COOKIE_NAME, slug, {
		path: '/',
		httpOnly: false,
		sameSite: 'lax',
		secure: event.url.protocol === 'https:',
		maxAge: 60 * 60 * 24 * 365
	});
}
