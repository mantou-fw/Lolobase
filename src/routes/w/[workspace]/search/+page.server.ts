import { error } from '@sveltejs/kit';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	computePublicTextEtag,
	getPublicDocsHtmlResponseHeaders,
	getPublicDocsShell,
	searchPublicDocs
} from '#lib/server/services/public-docs.service.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url, setHeaders, locals }) => {
	const slug = normalizeSegment(params.workspace ?? '');
	const isAuthenticated = Boolean(locals.user);
	const shell = slug
		? await getPublicDocsShell(slug, url.origin, { bypassCache: isAuthenticated })
		: null;
	if (!shell) error(404, 'Not found');
	const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
	const results = query
		? await searchPublicDocs(slug, query, 20, { bypassCache: isAuthenticated })
		: [];
	const headers: Record<string, string> = {
		...getPublicDocsHtmlResponseHeaders(isAuthenticated)
	};
	if (!isAuthenticated) {
		headers.ETag = computePublicTextEtag({
			kind: 'search',
			workspaceSlug: slug,
			body: `${query}:${JSON.stringify(results)}`
		});
	}
	setHeaders(headers);
	return { workspaceSlug: slug, query, results };
};
