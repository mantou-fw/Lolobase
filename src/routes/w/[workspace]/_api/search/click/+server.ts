import {
	isReservedPath,
	isValidPagePath,
	normalizePagePath
} from '#lib/domain/page/page-path.js';
import { resolvePublicSearchClientGuard } from '#lib/server/security/public-search-guard.js';
import { hasJsonContentType, readLimitedJsonBody } from '#lib/server/security/request-body.js';
import { recordPublicSearchClick } from '#lib/server/services/public-search.service.js';
import type { RequestHandler } from './$types';

const MAX_CLICK_BODY_BYTES = 4096;
const MAX_ANCHOR_CHARS = 200;
const MAX_QUERY_CHARS = 256;
const MAX_POSITION = 100;
const SAFE_ANCHOR_RE = /^[\p{L}\p{N}\p{M}_-]+$/u;

function clickResponse(
	status: number,
	authenticated: boolean,
	extraHeaders: Record<string, string> = {}
): Response {
	return new Response(status === 204 ? null : JSON.stringify({ error: 'Invalid request' }), {
		status,
		headers: {
			'X-Content-Type-Options': 'nosniff',
			Vary: 'Cookie',
			'Cache-Control': authenticated ? 'private, no-store' : 'no-store',
			...(status === 204 ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
			...extraHeaders
		}
	});
}

export const POST: RequestHandler = async ({ request, params, locals, getClientAddress }) => {
	const user = locals.user ?? null;
	const authenticated = Boolean(user);
	const guard = resolvePublicSearchClientGuard({
		userId: user?.id ?? null,
		getClientAddress: getClientAddress as (() => string) | undefined
	});
	const rate = guard.consume('search-click');
	if (!rate.allowed) {
		return clickResponse(429, authenticated, {
			'Retry-After': String(rate.retryAfterSeconds)
		});
	}
	if (!hasJsonContentType(request)) return clickResponse(415, authenticated);
	const parsed = await readLimitedJsonBody(request, MAX_CLICK_BODY_BYTES);
	if (!parsed.ok) return clickResponse(parsed.status, authenticated);
	const body =
		parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)
			? (parsed.value as Record<string, unknown>)
			: null;
	if (!body) return clickResponse(400, authenticated);

	const rawPath = typeof body.path === 'string' ? body.path : '';
	const pagePath = normalizePagePath(rawPath);
	if (!pagePath || !isValidPagePath(pagePath) || isReservedPath(pagePath)) {
		return clickResponse(400, authenticated);
	}
	const anchor = typeof body.anchor === 'string' ? body.anchor.trim() : '';
	if (anchor.length > MAX_ANCHOR_CHARS || (anchor !== '' && !SAFE_ANCHOR_RE.test(anchor))) {
		return clickResponse(400, authenticated);
	}
	let position = 1;
	if (body.position !== undefined && body.position !== null) {
		position = typeof body.position === 'number' ? body.position : Number.NaN;
		if (!Number.isInteger(position) || position < 1 || position > MAX_POSITION) {
			return clickResponse(400, authenticated);
		}
	}
	const query = typeof body.query === 'string' ? body.query.replace(/\s+/g, ' ').trim() : '';
	if (query.length > MAX_QUERY_CHARS) return clickResponse(400, authenticated);
	const searchId =
		typeof body.searchId === 'string' && body.searchId.trim() ? body.searchId.trim() : null;
	if (searchId && searchId.length > 64) return clickResponse(400, authenticated);

	// Well-formed requests always answer 204, whether or not the page exists:
	// the endpoint must never become an existence oracle for private pages.
	await recordPublicSearchClick({
		workspaceSlug: params.workspace ?? '',
		path: pagePath,
		anchor,
		position,
		query,
		searchId,
		userId: user?.id ?? null,
		userAgent: request.headers.get('user-agent')
	});
	return clickResponse(204, authenticated);
};
