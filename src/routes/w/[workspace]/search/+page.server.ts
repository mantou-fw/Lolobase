import { error } from '@sveltejs/kit';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	PUBLIC_DOCS_HTML_CACHE_CONTROL,
	getPublicDocsShell,
	searchPublicDocs
} from '#lib/server/services/public-docs.service.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url, setHeaders }) => {
	const slug = normalizeSegment(params.workspace ?? '');
	const shell = slug ? await getPublicDocsShell(slug, url.origin) : null;
	if (!shell) error(404, 'Not found');
	const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
	const results = query ? await searchPublicDocs(slug, query) : [];
	setHeaders({ 'Cache-Control': PUBLIC_DOCS_HTML_CACHE_CONTROL });
	return { workspaceSlug: slug, query, results };
};
