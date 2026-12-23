import type { RequestHandler } from '@sveltejs/kit';
import {
	PUBLIC_DOCS_TEXT_CONTENT_TYPE,
	buildLlmsFullTxt,
	computePublicTextEtag,
	getPublicDocsTextResponseHeaders,
	getPublicSiteOrigin,
	resolvePublicWorkspaceSlug
} from '#lib/server/services/public-docs.service.js';
import { buildNotModifiedHeaders, etagMatches } from '#lib/server/security/http-cache.js';

export const GET: RequestHandler = async ({ url, locals, request }) => {
	const isAuthenticated = Boolean((locals as { user?: unknown } | undefined)?.user);
	const workspace = resolvePublicWorkspaceSlug(url.searchParams.get('workspace'));
	const body = await buildLlmsFullTxt(workspace, getPublicSiteOrigin(url.origin), {
		bypassCache: isAuthenticated
	});
	const etag = computePublicTextEtag({ kind: 'llms-full', workspaceSlug: workspace, body });
	const headers: Record<string, string> = {
		'Content-Type': PUBLIC_DOCS_TEXT_CONTENT_TYPE,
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
