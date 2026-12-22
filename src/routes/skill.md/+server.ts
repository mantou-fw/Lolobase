import type { RequestHandler } from '@sveltejs/kit';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
	buildSkillMarkdown,
	getPublicSiteOrigin
} from '#lib/server/services/public-docs.service.js';

const HEADERS = {
	'Content-Type': PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
	'Cache-Control': PUBLIC_DOCS_CACHE_CONTROL,
	'X-Content-Type-Options': 'nosniff'
};

export const GET: RequestHandler = async ({ url }) => {
	return new Response(buildSkillMarkdown(getPublicSiteOrigin(url.origin)), {
		status: 200,
		headers: HEADERS
	});
};
