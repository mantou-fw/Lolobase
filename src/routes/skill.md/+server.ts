import type { RequestHandler } from '@sveltejs/kit';
import {
	PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
	buildSkillMarkdown,
	computePublicTextEtag,
	getPublicDocsTextResponseHeaders,
	getPublicSiteOrigin
} from '#lib/server/services/public-docs.service.js';
import { buildNotModifiedHeaders, etagMatches } from '#lib/server/security/http-cache.js';

export const GET: RequestHandler = async ({ url, locals, request }) => {
	const isAuthenticated = Boolean((locals as { user?: unknown } | undefined)?.user);
	const body = buildSkillMarkdown(getPublicSiteOrigin(url.origin));
	const etag = computePublicTextEtag({ kind: 'skill', body });
	const headers: Record<string, string> = {
		'Content-Type': PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
		'X-Content-Type-Options': 'nosniff',
		...getPublicDocsTextResponseHeaders(isAuthenticated, etag)
	};
	if (!isAuthenticated && etagMatches(request?.headers?.get('if-none-match'), etag)) {
		return new Response(null, {
			status: 304,
			headers: buildNotModifiedHeaders(new Headers(headers))
		});
	}
	return new Response(body, { status: 200, headers });
};
