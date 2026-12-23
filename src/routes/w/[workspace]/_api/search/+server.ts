import { resolvePublicSearchLimits } from '#lib/server/config/public-search-config.js';
import { resolvePublicSearchClientGuard } from '#lib/server/security/public-search-guard.js';
import { resolvePublicDocsCacheControl } from '#lib/server/services/public-docs.service.js';
import { searchPublicDocsHybrid } from '#lib/server/services/public-search.service.js';
import type { RequestHandler } from './$types';

function jsonResponse(
	body: unknown,
	status: number,
	authenticated: boolean,
	extraHeaders: Record<string, string> = {}
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'X-Content-Type-Options': 'nosniff',
			Vary: 'Cookie',
			// AMB-P1-1 / AMB-3: anonymous public responses may be cached (with
			// revalidation); authenticated responses are always private/no-store.
			'Cache-Control': authenticated ? 'private, no-store' : resolvePublicDocsCacheControl(),
			...extraHeaders
		}
	});
}

export const GET: RequestHandler = async ({ url, params, locals, request, getClientAddress }) => {
	const user = locals.user ?? null;
	const authenticated = Boolean(user);
	const guard = resolvePublicSearchClientGuard({
		userId: user?.id ?? null,
		getClientAddress: getClientAddress as (() => string) | undefined
	});
	const rate = guard.consume('search');
	if (!rate.allowed) {
		return jsonResponse({ error: 'Too many requests' }, 429, authenticated, {
			'Retry-After': String(rate.retryAfterSeconds)
		});
	}

	const limits = resolvePublicSearchLimits();
	const rawQuery = url.searchParams.get('q') ?? '';
	if (rawQuery.length > limits.maxQueryChars) {
		return jsonResponse(
			{ error: `Query must be at most ${limits.maxQueryChars} characters` },
			400,
			authenticated
		);
	}

	const outcome = await searchPublicDocsHybrid({
		workspaceSlug: params.workspace ?? '',
		query: rawQuery,
		version: url.searchParams.get('version'),
		tab: url.searchParams.get('tab'),
		lang: url.searchParams.get('lang'),
		limit: url.searchParams.get('limit'),
		bypassCache: authenticated,
		userId: user?.id ?? null,
		userAgent: request.headers.get('user-agent'),
		recordTelemetry: true
	});
	if (!outcome) return jsonResponse({ error: 'Not found' }, 404, authenticated);
	return jsonResponse({ results: outcome.results }, 200, authenticated);
};
