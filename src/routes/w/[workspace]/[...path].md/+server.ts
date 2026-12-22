import type { RequestHandler } from '@sveltejs/kit';
import { buildRawMarkdownUrl } from '#lib/domain/page/page-markdown.js';
import { isValidPagePath, normalizePagePath, normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
	findPublicDocsRedirect,
	getPublicPageMarkdown
} from '#lib/server/services/public-docs.service.js';

const NOT_FOUND_HEADERS = {
	'Content-Type': 'text/plain; charset=utf-8',
	'Cache-Control': 'no-store',
	'X-Content-Type-Options': 'nosniff'
};

const PUBLIC_PAGE_HEADERS = {
	'Content-Type': PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
	'Cache-Control': PUBLIC_DOCS_CACHE_CONTROL,
	'X-Content-Type-Options': 'nosniff'
};

function notFound(): Response {
	return new Response('Not found', { status: 404, headers: NOT_FOUND_HEADERS });
}

export const GET: RequestHandler = async ({ params }) => {
	const workspaceSlug = normalizeSegment(params.workspace ?? '');
	const pagePath = normalizePagePath(params.path ?? '');
	if (!workspaceSlug || !pagePath || !isValidPagePath(pagePath)) return notFound();
	const redirectTarget = await findPublicDocsRedirect(pagePath, workspaceSlug);
	if (redirectTarget) {
		return new Response(null, {
			status: 308,
			headers: {
				Location: buildRawMarkdownUrl(workspaceSlug, redirectTarget),
				'Cache-Control': 'no-store'
			}
		});
	}
	const content = await getPublicPageMarkdown(pagePath, workspaceSlug);
	if (content === null) return notFound();
	return new Response(content, { status: 200, headers: PUBLIC_PAGE_HEADERS });
};
