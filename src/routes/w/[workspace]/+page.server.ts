import { error, redirect } from '@sveltejs/kit';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	buildPublicDocsLinkHeader,
	getPublicDocsHomePath,
	getPublicDocsHtmlResponseHeaders,
	getPublicDocsRedirectHeaders,
	loadPublicDocsPage
} from '#lib/server/services/public-docs.service.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url, setHeaders, locals }) => {
	const slug = normalizeSegment(params.workspace ?? '');
	const homePath = slug
		? await getPublicDocsHomePath(slug, { bypassCache: Boolean(locals.user) })
		: null;
	if (!homePath) error(404, 'Not found');
	const result = await loadPublicDocsPage(slug, homePath, {
		origin: url.origin,
		version: url.searchParams.get('version'),
		bypassCache: Boolean(locals.user)
	});
	if (!result) error(404, 'Not found');
	if (result.redirectTo) {
		setHeaders(getPublicDocsRedirectHeaders());
		redirect(308, result.redirectTo);
	}
	if (!result.page) error(404, 'Not found');
	setHeaders({
		...getPublicDocsHtmlResponseHeaders(Boolean(locals.user)),
		...(result.etag ? { ETag: result.etag } : {}),
		Link: buildPublicDocsLinkHeader(result.page.workspaceSlug, result.page.path)
	});
	return { pageData: result.page };
};
