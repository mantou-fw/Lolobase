import { error } from '@sveltejs/kit';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	getPublicDocsHtmlResponseHeaders,
	getPublicDocsShell,
	searchPublicDocs
} from '#lib/server/services/public-docs.service.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url, setHeaders, locals }) => {
	const slug = normalizeSegment(params.workspace ?? '');
	const shell = slug
		? await getPublicDocsShell(slug, url.origin, { bypassCache: Boolean(locals.user) })
		: null;
	if (!shell) error(404, 'Not found');
	const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
	const results = query ? await searchPublicDocs(slug, query) : [];
	setHeaders(getPublicDocsHtmlResponseHeaders(Boolean(locals.user)));
	return { workspaceSlug: slug, query, results };
};
