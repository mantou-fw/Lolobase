import type { LayoutServerLoad } from './$types';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import { getPublicDocsShell } from '#lib/server/services/public-docs.service.js';

export const load: LayoutServerLoad = async ({ params, url, locals }) => {
	const slug = normalizeSegment(params.workspace ?? '');
	const docsShell = slug ? await getPublicDocsShell(slug, url.origin) : null;
	return {
		docsShell,
		isAuthenticated: Boolean(locals.user)
	};
};
