import { query } from '$app/server';
import { searchPagesSchema } from '#lib/domain/page/page.schema.js';
import { unifiedSearchSchema } from '#lib/domain/search/unified-search.types.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { searchPages, searchWorkspaceUnified } from '#lib/server/services/search.service.js';

export const searchWikiPages = query(searchPagesSchema, async (input) => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return searchPages(input, workspace, actor.rbacRole);
});

export const searchWorkspaceAll = query(unifiedSearchSchema, async (input) => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return searchWorkspaceUnified(input, workspace, actor.rbacRole);
});
