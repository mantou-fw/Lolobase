import type { RequestHandler } from '@sveltejs/kit';
import {
	PUBLIC_DOCS_SITEMAP_CONTENT_TYPE,
	buildSitemapXml,
	computePublicTextEtag,
	getPublicDocsTextResponseHeaders
} from '#lib/server/services/public-docs.service.js';
import { buildNotModifiedHeaders, etagMatches } from '#lib/server/security/http-cache.js';

export const GET: RequestHandler = async ({ url, locals, request }) => {
	const isAuthenticated = Boolean((locals as { user?: unknown } | undefined)?.user);
	const xml = await buildSitemapXml(url.origin, { bypassCache: isAuthenticated });
	const etag = computePublicTextEtag({ kind: 'sitemap', body: xml });
	const headers: Record<string, string> = {
		'Content-Type': PUBLIC_DOCS_SITEMAP_CONTENT_TYPE,
		'X-Content-Type-Options': 'nosniff',
		...getPublicDocsTextResponseHeaders(isAuthenticated, etag)
	};
	if (!isAuthenticated && etagMatches(request?.headers?.get('if-none-match'), etag)) {
		return new Response(null, {
			status: 304,
			headers: buildNotModifiedHeaders(new Headers(headers))
		});
	}
	return new Response(xml, { status: 200, headers });
};
