import type { RequestHandler } from '@sveltejs/kit';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	PUBLIC_DOCS_SITEMAP_CONTENT_TYPE,
	buildSitemapXml
} from '#lib/server/services/public-docs.service.js';

export const GET: RequestHandler = async ({ url }) => {
	const xml = await buildSitemapXml(url.origin);
	return new Response(xml, {
		status: 200,
		headers: {
			'Content-Type': PUBLIC_DOCS_SITEMAP_CONTENT_TYPE,
			'Cache-Control': PUBLIC_DOCS_CACHE_CONTROL,
			'X-Content-Type-Options': 'nosniff'
		}
	});
};
