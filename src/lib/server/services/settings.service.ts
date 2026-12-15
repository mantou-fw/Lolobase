import type { UpdateSettingsInput } from '../../domain/settings/settings.schema.js';
import type { WorkspaceSettings, WorkspaceStats } from '../../domain/settings/settings.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { listAssets } from '../repositories/asset.repo.js';
import { listAllGraphEdges } from '../repositories/link.repo.js';
import { findPageSummaries } from '../repositories/page.repo.js';
import { readWorkspaceSettings, writeWorkspaceSettings } from '../repositories/settings.repo.js';
import { countAllVersions } from '../repositories/version.repo.js';

export async function getWorkspaceSettings(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceSettings> {
	return readWorkspaceSettings(workspaceId);
}

export async function updateWorkspaceSettings(
	input: UpdateSettingsInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceSettings> {
	return writeWorkspaceSettings(
		{
			siteTitle: input.siteTitle,
			siteDescription: input.siteDescription,
			homePath: input.homePath,
			showDraftsInSidebar: input.showDraftsInSidebar,
			requireApprovalForEdits: input.requireApprovalForEdits
		},
		workspaceId
	);
}

export async function getWorkspaceStats(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceStats> {
	const [pages, versionCount, assets, edges] = await Promise.all([
		findPageSummaries(workspaceId),
		countAllVersions(workspaceId),
		listAssets(workspaceId),
		listAllGraphEdges(workspaceId)
	]);

	const uniqueTags = new Set<string>();
	let publishedCount = 0;
	let draftCount = 0;

	for (const page of pages) {
		if (page.publishState === 'published') publishedCount += 1;
		else draftCount += 1;
		for (const tag of page.tags) uniqueTags.add(tag);
	}

	return {
		pageCount: pages.length,
		publishedCount,
		draftCount,
		tagCount: uniqueTags.size,
		versionCount,
		assetCount: assets.length,
		linkCount: edges.length
	};
}
