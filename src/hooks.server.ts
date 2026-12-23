import { redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { AUTH_COOKIE_NAME } from '#lib/server/security/auth-guard.js';
import { WORKSPACE_COOKIE_NAME } from '#lib/server/security/workspace-context.js';
import { verifyNativeAccessToken } from '#lib/server/services/auth.service.js';
import {
	resolvePublicDocsHtmlCacheControl,
	resolvePublicDocsMarkdownNegotiation
} from '#lib/server/services/public-docs.service.js';
import { prefersMarkdownOverHtml } from '#lib/domain/docs/accept-negotiation.js';
import { runWithRequestCache } from '#lib/server/cache/request-cache.js';
import { resolveActiveWorkspaceMembership } from '#lib/server/repositories/membership.repo.js';
import { findPublicUserById } from '#lib/server/repositories/user.repo.js';
import { getBetterAuth } from '#lib/server/auth.js';
import { getAssetStorageCspOrigins } from '#lib/server/storage/object-store.js';
import { runWithTenantContext } from '#lib/server/db/tenant-context.js';
import { withTx } from '#lib/server/db/client.js';
import { resolveTenantContext } from '#lib/server/repositories/tenant-resolver.js';
import {
	mergeCspWithStorageOrigins,
	prepareNotModifiedHeaders
} from '#lib/server/security/csp.js';
import { etagMatches } from '#lib/server/security/http-cache.js';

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

function isAuthApiRoute(pathname: string): boolean {
	return pathname.startsWith('/_api/auth');
}

function buildSafeRedirectTarget(pathname: string, search: string): string {
	const combined = `${pathname}${search}`;
	if (!combined.startsWith('/') || combined.startsWith('//')) return '/';
	return combined;
}

function notFoundResponse(): Response {
	return new Response('Not found', {
		status: 404,
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'no-store',
			Vary: 'Cookie',
			'X-Content-Type-Options': 'nosniff'
		}
	});
}

function appendCookieVary(headers: Headers): void {
	const existing = headers.get('vary');
	if (!existing) {
		headers.set('Vary', 'Cookie');
		return;
	}
	const entries = existing.split(',').map((entry) => entry.trim().toLowerCase());
	if (!entries.includes('cookie')) headers.set('Vary', `${existing}, Cookie`);
}

/** D-09 AMB-P1-4: negotiation routes always carry `Vary: Accept, Cookie`. */
function appendAcceptCookieVary(headers: Headers): void {
	const existing = headers.get('vary');
	if (!existing) {
		headers.set('Vary', 'Accept, Cookie');
		return;
	}
	const entries = existing.split(',').map((entry) => entry.trim().toLowerCase());
	const additions: string[] = [];
	if (!entries.includes('accept')) additions.push('Accept');
	if (!entries.includes('cookie')) additions.push('Cookie');
	if (additions.length > 0) headers.set('Vary', `${existing}, ${additions.join(', ')}`);
}

/**
 * Docs HTML routes under /w/{workspace}: everything except the anonymous MCP
 * transport, raw `.md` endpoints, assets and `_api` routes. Shared by the
 * `Accept: text/markdown` negotiation and the response cache policy below.
 */
function isDocsHtmlPath(pathname: string): boolean {
	const isPublicMcpRoute = /^\/w\/[^/]+\/mcp\/?$/.test(pathname);
	return (
		(pathname === '/w' || pathname.startsWith('/w/')) &&
		!isPublicMcpRoute &&
		!pathname.endsWith('.md') &&
		!pathname.includes('/_assets/') &&
		!/\/_api(?:\/|$)/.test(pathname)
	);
}

export const handle: Handle = async ({ event, resolve }) => {
	const pathname = event.url.pathname;
	// Health probes are unauthenticated and must work even while dependencies
	// are still warming up; never add DB round-trips or redirects here.
	if (pathname === '/_health') {
		return runWithRequestCache(() => resolve(event));
	}

	const request = (event as { request?: Request }).request;
	const hostHeader = request?.headers?.get('host') ?? null;
	let requestHostname = event.url.hostname;
	if (hostHeader) {
		const trimmed = hostHeader.trim();
		if (trimmed.startsWith('[')) {
			const end = trimmed.indexOf(']');
			requestHostname = end > 0 ? trimmed.slice(0, end + 1) : trimmed;
		} else if (trimmed) {
			requestHostname = trimmed.split(':')[0] || requestHostname;
		}
	}
	// Host/URL tenant resolution (E16.3). Unknown hosts fall back to the
	// default organization for single-tenant self-host compatibility. This also
	// triggers lazy bootstrap before any auth-pool configuration is needed.
	const org = await resolveTenantContext({ hostname: requestHostname });
	const tenantContext = { orgId: org.orgId, source: org.source };
	const cookieHeader = request?.headers?.get('cookie') ?? null;
	const token = event.cookies.get(AUTH_COOKIE_NAME);
	const hasBetterAuth = hasBetterAuthCookie(cookieHeader);
	let resolvedUser = await verifyNativeAccessToken(token);
	if (!resolvedUser && hasBetterAuth && request) {
		try {
			const session = await getBetterAuth().api.getSession({
				headers: request.headers
			});
			if (session?.user?.id) {
				resolvedUser = await findPublicUserById(session.user.id);
			}
		} catch {
			// Invalid/expired Better Auth cookie: stay anonymous.
		}
	}
	const rawWorkspaceCookie = event.cookies.get(WORKSPACE_COOKIE_NAME);

	let response: Response;
	try {
		response = await runWithTenantContext(tenantContext, () =>
			withTx(async () => {
				let user = resolvedUser;
				if (!user && token) {
					// Sessions created under the resolved org (non-default) are visible here.
					user = await verifyNativeAccessToken(token);
				}
				if (!user && hasBetterAuth && request) {
					try {
						const session = await getBetterAuth().api.getSession({
							headers: request.headers
						});
						if (session?.user?.id) {
							user = await findPublicUserById(session.user.id);
						}
					} catch {
						// Invalid/expired Better Auth cookie: stay anonymous.
					}
				}
				const membership = user
					? await resolveActiveWorkspaceMembership(user.id, rawWorkspaceCookie)
					: null;

				event.locals.user = user;
				// Workspace-scoped membership role is authoritative (never users.role).
				event.locals.role = membership?.role ?? null;
				event.locals.workspaceSlug = membership?.workspaceSlug ?? null;

				const publicPath = isPublicPath(pathname);
				const apiRoute = isApiRoute(pathname);
				const authApiRoute = isAuthApiRoute(pathname);
				const hasCredentials = Boolean(token || hasBetterAuth);
				if (!user && !publicPath && !apiRoute) {
					if (hasCredentials) return notFoundResponse();
					const target = buildSafeRedirectTarget(pathname, event.url.search ?? '');
					const query =
						target === '/'
							? 'mode=signup'
							: `mode=signup&redirect=${encodeURIComponent(target)}`;
					redirect(303, `/_auth?${query}`);
				}
				// Cross-org authenticated probes for non-public pages/APIs/assets
				// resolve to a uniform 404 (AMB-2 / AC-E16); public docs under /w/*
				// and public text endpoints remain readable as public docs.
				if (user && !membership && !publicPath && !authApiRoute) {
					return notFoundResponse();
				}

				// E4.4 / AMB-P1-4: explicit `Accept: text/markdown` preference on a
				// docs HTML URL returns the same F1 plain Markdown as the `.md`
				// endpoint. Ties, wildcards and `text/*` keep serving HTML.
				if (
					isDocsHtmlPath(pathname) &&
					prefersMarkdownOverHtml(request?.headers?.get('accept') ?? null)
				) {
					const negotiated = await resolvePublicDocsMarkdownNegotiation({
						pathname,
						origin: event.url.origin,
						bypassCache: Boolean(user),
						isAuthenticated: Boolean(user)
					});
					if (negotiated) return negotiated;
				}

				return runWithRequestCache(() => resolve(event));
			})
		);
	} catch (thrown) {
		// SvelteKit redirect/error objects are thrown intentionally; let them through.
		throw thrown;
	}

	const headers = new Headers(response.headers);
	const isAuthenticated = Boolean(event.locals.user);
	// /w/{ws}/mcp is the anonymous MCP transport, not a docs HTML page: it
	// manages its own no-store/CORS headers and must never be HTML-cached
	// (PHASE1-SPEC E4.1.4).
	const isDocsHtmlRoute = isDocsHtmlPath(pathname);
	const isPublicTextRoute =
		pathname.endsWith('.md') ||
		pathname === '/llms.txt' ||
		pathname === '/llms-full.txt' ||
		pathname === '/sitemap.xml' ||
		pathname === '/skill.md';
	const isPublicAssetRoute = pathname.startsWith('/w/') && pathname.includes('/_assets/');
	const isDualPublicRoute =
		isDocsHtmlRoute || isPublicTextRoute || isPublicAssetRoute;

	if (isAuthenticated) {
		// AMB-3 strict reading: any authenticated request is private, no-store
		// and never shares browser/proxy/shared caches.
		headers.set('Cache-Control', 'private, no-store');
		if (isDualPublicRoute) {
			if (isDocsHtmlRoute) appendAcceptCookieVary(headers);
			else appendCookieVary(headers);
		}
	} else if (isDocsHtmlRoute) {
		if (response.status === 304) {
			appendAcceptCookieVary(headers);
		} else if (response.status >= 300) {
			headers.set('Cache-Control', 'no-store');
			appendAcceptCookieVary(headers);
		} else if (response.status === 200) {
			headers.set('Cache-Control', resolvePublicDocsHtmlCacheControl());
			appendAcceptCookieVary(headers);
		} else {
			appendAcceptCookieVary(headers);
		}
	} else if (isPublicAssetRoute || isPublicTextRoute) {
		if (response.status === 304) {
			appendCookieVary(headers);
		} else if (response.status >= 300) {
			headers.set('Cache-Control', 'no-store');
			appendCookieVary(headers);
		} else {
			appendCookieVary(headers);
		}
	} else if (response.status >= 300 && pathname.startsWith('/_api/')) {
		headers.set('Cache-Control', 'no-store');
	}

	if (!isAuthenticated) {
		const etag = headers.get('etag');
		const ifNoneMatch = request?.headers?.get('if-none-match');
		const method = (request?.method ?? 'GET').toUpperCase();
		if (
			response.status === 200 &&
			(method === 'GET' || method === 'HEAD') &&
			etag &&
			etagMatches(ifNoneMatch, etag)
		) {
			return new Response(null, {
				status: 304,
				headers: prepareNotModifiedHeaders(headers)
			});
		}
	}

	const storageOrigins = getAssetStorageCspOrigins();
	if (
		storageOrigins.length > 0 &&
		(isDocsHtmlRoute ||
			(headers.get('content-type') ?? '').toLowerCase().includes('text/html'))
	) {
		// Preserve SvelteKit's per-request nonce while extending storage origins.
		headers.set(
			'Content-Security-Policy',
			mergeCspWithStorageOrigins(headers.get('Content-Security-Policy'), storageOrigins)
		);
	}

	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
};
