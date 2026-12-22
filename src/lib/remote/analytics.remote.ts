import { command, query } from '$app/server';
import { z } from 'zod';
import { pagePathSchema } from '#lib/domain/page/page.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	getDocsAnalyticsSummary,
	recordPageCopyEvent
} from '#lib/server/services/analytics.service.js';
import { listWorkspaceReaderEscalations } from '#lib/server/services/reader-handoff.service.js';
import { reindexWorkspaceDocs } from '#lib/server/services/reader-index.service.js';

export const recordPageCopyCommand = command(
	z.object({ pagePath: pagePathSchema }),
	async ({ pagePath }) => {
		const actor = await assertPermission('pages:read');
		const workspace = await resolveActiveWorkspaceSlug();
		return recordPageCopyEvent({ pagePath }, actor, workspace);
	}
);

export const fetchAnalyticsSummary = query(async () => {
	await assertPermission('workspaces:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	return getDocsAnalyticsSummary(workspace);
});

export const fetchReaderEscalations = query(async () => {
	await assertPermission('workspaces:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	return listWorkspaceReaderEscalations(workspace, 50);
});

export const reindexDocsCommand = command(
	z.object({
		pagePaths: z.array(z.string().trim().min(1).max(255)).max(50).optional()
	}),
	async (input) => {
		await assertPermission('workspaces:manage');
		const workspace = await resolveActiveWorkspaceSlug();
		return reindexWorkspaceDocs(workspace, {
			...(input.pagePaths ? { pagePaths: input.pagePaths } : {})
		});
	}
);
