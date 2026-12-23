import type { LayoutServerLoad } from './$types';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import { getPublicDocsShell } from '#lib/server/services/public-docs.service.js';
import { getPublicReaderSettings } from '#lib/server/services/reader-provider.service.js';

export const load: LayoutServerLoad = async ({ params, url, locals }) => {
	const slug = normalizeSegment(params.workspace ?? '');
	const docsShell = slug
		? await getPublicDocsShell(slug, url.origin, { bypassCache: Boolean(locals.user) })
		: null;
	let reader = { enabled: false, maxQuestionChars: 1000 };
	try {
		reader = getPublicReaderSettings();
	} catch {
		// Keep the assistant disabled if optional provider config fails closed.
	}
	return {
		docsShell,
		reader,
		isAuthenticated: Boolean(locals.user)
	};
};
