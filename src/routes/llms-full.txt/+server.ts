import type { RequestHandler } from '@sveltejs/kit';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	PUBLIC_DOCS_TEXT_CONTENT_TYPE,
	buildLlmsFullTxt,
	resolvePublicWorkspaceSlug,
	getPublicSiteOrigin
} from '#lib/server/services/public-docs.service.js';

const HEADERS = {
	'Content-Type': PUBLIC_DOCS_TEXT_CONTENT_TYPE,
	'Cache-Control': PUBLIC_DOCS_CACHE_CONTROL,
	'X-Content-Type-Options': 'nosniff'
};

export const GET: RequestHandler = async ({ url }) => {
	const workspace = resolvePublicWorkspaceSlug(url.searchParams.get('workspace'));
	const body = await buildLlmsFullTxt(workspace, getPublicSiteOrigin(url.origin));
	return new Response(body, { status: 200, headers: HEADERS });
};
