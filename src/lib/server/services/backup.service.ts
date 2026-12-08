import type { PageVersion } from '../../domain/page/page.types.js';
import type { WorkspaceSettings } from '../../domain/settings/settings.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { findAllPages, type PageRow } from '../repositories/page.repo.js';
import { readWorkspaceSettings } from '../repositories/settings.repo.js';
import { listAllVersions } from '../repositories/version.repo.js';

export interface WorkspaceBackupPayload {
	exportedAt: string;
	formatVersion: 2;
	workspaceSlug: string;
	settings: WorkspaceSettings;
	pages: PageRow[];
	versions: PageVersion[];
}

export async function createWorkspaceBackup(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceBackupPayload> {
	const [settings, pages, versions] = await Promise.all([
		readWorkspaceSettings(workspaceId),
		findAllPages(workspaceId),
		listAllVersions(workspaceId)
	]);

	return {
		exportedAt: new Date().toISOString(),
		formatVersion: 2,
		workspaceSlug: workspaceId,
		settings,
		pages,
		versions
	};
}
