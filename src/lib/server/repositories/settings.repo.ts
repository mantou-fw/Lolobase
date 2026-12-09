import type { WorkspaceSettings } from '../../domain/settings/settings.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { findWorkspaceBySlug, updateWorkspaceRecord } from './workspace.repo.js';

export async function readWorkspaceSettings(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceSettings> {
	const workspace =
		(await findWorkspaceBySlug(workspaceSlug)) ??
		(await findWorkspaceBySlug(DEFAULT_WORKSPACE_SLUG));

	return {
		siteTitle: workspace?.name || 'Lolobase',
		siteDescription: workspace?.description ?? '',
		homePath: workspace?.homePath || 'home',
		showDraftsInSidebar: workspace?.showDraftsInSidebar ?? true,
		requireApprovalForEdits: workspace?.requireApprovalForEdits ?? false,
		updatedAt: workspace?.updatedAt || new Date().toISOString()
	};
}

export async function writeWorkspaceSettings(
	input: {
		siteTitle: string;
		siteDescription: string;
		homePath: string;
		showDraftsInSidebar: boolean;
		requireApprovalForEdits: boolean;
	},
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceSettings> {
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) {
		throw new Error(`Workspace "${workspaceSlug}" not found`);
	}

	const updated = await updateWorkspaceRecord({
		id: workspace.id,
		name: input.siteTitle,
		description: input.siteDescription,
		icon: workspace.icon,
		homePath: input.homePath,
		showDraftsInSidebar: input.showDraftsInSidebar,
		requireApprovalForEdits: input.requireApprovalForEdits,
		now: new Date().toISOString()
	});

	return {
		siteTitle: updated.name,
		siteDescription: updated.description,
		homePath: updated.homePath,
		showDraftsInSidebar: updated.showDraftsInSidebar,
		requireApprovalForEdits: updated.requireApprovalForEdits,
		updatedAt: updated.updatedAt
	};
}
