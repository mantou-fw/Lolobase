import { redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { AUTH_COOKIE_NAME, LEGACY_SURREAL_AUTH_COOKIE_NAME } from '#lib/server/security/auth-guard.js';
import { verifyNativeAccessToken } from '#lib/server/services/auth.service.js';
import { resolveRoleBySlug } from '#lib/server/services/rbac.service.js';

const PUBLIC_EXACT_PATHS = new Set(['/_auth', '/_mcp', '/robots.txt', '/favicon.svg']);
const PUBLIC_PREFIXES = ['/_auth/', '/_mcp/', '/_app/', '/_api/'];

function isPublicPath(pathname: string): boolean {
	if (PUBLIC_EXACT_PATHS.has(pathname)) return true;
	return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function buildSafeRedirectTarget(pathname: string, search: string): string {
	const combined = `${pathname}${search}`;
	if (!combined.startsWith('/') || combined.startsWith('//')) return '/';
	return combined;
}

export const handle: Handle = async ({ event, resolve }) => {
	const token =
		event.cookies.get(AUTH_COOKIE_NAME) ??
		event.cookies.get(LEGACY_SURREAL_AUTH_COOKIE_NAME);
	const user = await verifyNativeAccessToken(token);

	event.locals.user = user;
	event.locals.role = user ? await resolveRoleBySlug(user.role) : null;

	if (!user && !isPublicPath(event.url.pathname)) {
		const target = buildSafeRedirectTarget(event.url.pathname, event.url.search);
		const query =
			target === '/'
				? 'mode=signup'
				: `mode=signup&redirect=${encodeURIComponent(target)}`;
		redirect(303, `/_auth?${query}`);
	}

	return resolve(event);
};
