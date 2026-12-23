import type { RequestHandler } from '@sveltejs/kit';
import { buildRawMarkdownUrl } from '#lib/domain/page/page-markdown.js';
import { isValidPagePath, normalizePagePath, normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
	getPublicDocsTextResponseHeaders,
	getPublicPageMarkdownResult,
	resolvePublicDocsRedirectDecision
} from '#lib/server/services/public-docs.service.js';
import { buildNotModifiedHeaders, etagMatches } from '#lib/server/security/http-cache.js';

const NOT_FOUND_HEADERS = {
	'Content-Type': 'text/plain; charset=utf-8',
	'Cache-Control': 'no-store',
	Vary: 'Cookie',
	'X-Content-Type-Options': 'nosniff'
};

function notFound(): Response {
	return new Response('Not found', { status: 404, headers: NOT_FOUND_HEADERS });
}

export const GET: RequestHandler = async ({ params, locals, request, url }) => {
	const workspaceSlug = normalizeSegment(params.workspace ?? '');
	const pagePath = normalizePagePath(params.path ?? '');
	if (!workspaceSlug || !pagePath || !isValidPagePath(pagePath)) return notFound();
	const isAuthenticated = Boolean((locals as { user?: unknown } | undefined)?.user);
	const redirectDecision = await resolvePublicDocsRedirectDecision(pagePath, workspaceSlug, {
		bypassCache: isAuthenticated
	});
	if (redirectDecision.kind === 'invalid') return notFound();
	if (redirectDecision.kind === 'redirect') {
		return new Response(null, {
			status: 308,
			headers: {
				Location: buildRawMarkdownUrl(workspaceSlug, redirectDecision.to),
				'Cache-Control': 'no-store',
				Vary: 'Cookie'
			}
		});
	}
	const result = await getPublicPageMarkdownResult(pagePath, workspaceSlug, {
		bypassCache: isAuthenticated,
		origin: url?.origin
	});
	if (result === null) return notFound();
	const headers: Record<string, string> = {
		'Content-Type': PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
		'X-Content-Type-Options': 'nosniff',
		...getPublicDocsTextResponseHeaders(isAuthenticated, result.etag)
	};
	if (
		!isAuthenticated &&
		etagMatches(request?.headers?.get('if-none-match'), result.etag)
	) {
		return new Response(null, {
			status: 304,
			headers: buildNotModifiedHeaders(new Headers(headers))
		});
	}
	return new Response(result.content, { status: 200, headers });
};
