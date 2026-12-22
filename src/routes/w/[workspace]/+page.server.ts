import { error, redirect } from '@sveltejs/kit';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	PUBLIC_DOCS_HTML_CACHE_CONTROL,
	getPublicDocsShell,
	loadPublicDocsPage
} from '#lib/server/services/public-docs.service.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url, setHeaders }) => {
	const slug = normalizeSegment(params.workspace ?? '');
	const shell = slug ? await getPublicDocsShell(slug, url.origin) : null;
	if (!shell) error(404, 'Not found');
	const result = await loadPublicDocsPage(slug, shell.homePath, {
		origin: url.origin,
		version: url.searchParams.get('version')
	});
	if (!result) error(404, 'Not found');
	if (result.redirectTo) redirect(308, result.redirectTo);
	if (!result.page) error(404, 'Not found');
	setHeaders({ 'Cache-Control': PUBLIC_DOCS_HTML_CACHE_CONTROL });
	return { pageData: result.page };
};
