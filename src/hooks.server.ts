import { redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { AUTH_COOKIE_NAME } from '#lib/server/security/auth-guard.js';
import { WORKSPACE_COOKIE_NAME } from '#lib/server/security/workspace-context.js';
import { verifyNativeAccessToken } from '#lib/server/services/auth.service.js';
import { PUBLIC_DOCS_HTML_CACHE_CONTROL, resolvePublicDocsHtmlCacheControl } from '#lib/server/services/public-docs.service.js';
import { runWithRequestCache } from '#lib/server/cache/request-cache.js';
import { resolveActiveWorkspaceMembership } from '#lib/server/repositories/membership.repo.js';
import { findPublicUserById } from '#lib/server/repositories/user.repo.js';
import { getBetterAuth } from '#lib/server/auth.js';
import { getAssetStorageCspOrigins } from '#lib/server/storage/object-store.js';

function hasBetterAuthCookie(cookieHeader: string | null): boolean {
	if (!cookieHeader) return false;
	return /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/.test(cookieHeader);
}

const PUBLIC_EXACT_PATHS = new Set([
	'/_auth',
	'/_mcp',
	'/llms.txt',
	'/llms-full.txt',
	'/skill.md',
	'/sitemap.xml',
	'/robots.txt',
	'/favicon.svg',
	'/_health',
	'/_api/webhooks/github'
]);
const PUBLIC_PREFIXES = ['/_auth/', '/_mcp/', '/_app/'];
const API_PREFIX = '/_api/';

function isPublicPath(pathname: string): boolean {
	const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
	if (PUBLIC_EXACT_PATHS.has(normalized)) return true;
	// Public Docs mode lives under /w/<workspace>. It exposes only public,
	// published, non-excluded pages and returns a uniform 404 otherwise.
	if (normalized === '/w' || normalized.startsWith('/w/')) return true;
	return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isApiRoute(pathname: string): boolean {
	return pathname === '/_api' || pathname.startsWith(API_PREFIX);
}

function buildSafeRedirectTarget(pathname: string, search: string): string {
	const combined = `${pathname}${search}`;
	if (!combined.startsWith('/') || combined.startsWith('//')) return '/';
	return combined;
}

export const handle: Handle = async ({ event, resolve }) => {
	const token = event.cookies.get(AUTH_COOKIE_NAME);
	let user = await verifyNativeAccessToken(token);
	const cookieHeader = event.request?.headers?.get('cookie') ?? null;
	if (!user && hasBetterAuthCookie(cookieHeader)) {
		try {
			const session = await getBetterAuth().api.getSession({
				headers: event.request.headers
			});
			if (session?.user?.id) {
				user = await findPublicUserById(session.user.id);
			}
		} catch {
			// Invalid/expired Better Auth cookie: stay anonymous.
		}
	}
	const rawWorkspaceCookie = event.cookies.get(WORKSPACE_COOKIE_NAME);
	const membership = user
		? await resolveActiveWorkspaceMembership(user.id, rawWorkspaceCookie)
		: null;

	event.locals.user = user;
	// Workspace-scoped membership role is authoritative (never users.role).
	event.locals.role = membership?.role ?? null;
	event.locals.workspaceSlug = membership?.workspaceSlug ?? null;

	if (!user && !isPublicPath(event.url.pathname) && !isApiRoute(event.url.pathname)) {
		const target = buildSafeRedirectTarget(event.url.pathname, event.url.search);
		const query =
			target === '/'
				? 'mode=signup'
				: `mode=signup&redirect=${encodeURIComponent(target)}`;
		redirect(303, `/_auth?${query}`);
	}

	const response = await runWithRequestCache(() => resolve(event));
	const pathname = event.url.pathname;
	const isDocsHtmlRoute =
		(pathname === '/w' || pathname.startsWith('/w/')) &&
		!pathname.endsWith('.md') &&
		!pathname.includes('/_assets/') &&
		!/\/_api(?:\/|$)/.test(pathname);
	if (isDocsHtmlRoute) {
		const headers = new Headers(response.headers);
		if (event.locals.user) {
			headers.set('Cache-Control', 'private, no-store');
			headers.set('Vary', 'Cookie');
		} else if (response.status >= 300) {
			headers.set('Cache-Control', 'no-store');
			headers.set('Vary', 'Cookie');
		} else if (response.status === 200) {
			headers.set('Cache-Control', resolvePublicDocsHtmlCacheControl());
		}
		const storageOrigins = getAssetStorageCspOrigins();
		if (storageOrigins.length > 0) {
			const origins = storageOrigins.join(' ');
			headers.set(
				'Content-Security-Policy',
				`img-src 'self' data: blob: ${origins}; connect-src 'self' ${origins}`
			);
		}
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	}
	if (
		event.locals.user &&
		(pathname === '/llms.txt' ||
			pathname === '/llms-full.txt' ||
			pathname === '/sitemap.xml' ||
			pathname.startsWith('/w/') ||
			pathname.startsWith('/_api/'))
	) {
		const headers = new Headers(response.headers);
		headers.set('Cache-Control', 'private, no-store');
		headers.set('Vary', 'Cookie');
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	}
	return response;
};
