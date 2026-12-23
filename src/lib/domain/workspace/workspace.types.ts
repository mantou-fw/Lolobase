export const DEFAULT_WORKSPACE_SLUG = 'default';

export type WorkspaceSourceOfTruth = 'database' | 'git';

export interface WorkspaceSummary {
	id: string;
	slug: string;
	name: string;
	description: string;
	icon: string;
	homePath: string;
	showDraftsInSidebar: boolean;
	requireApprovalForEdits: boolean;
	isDefault: boolean;
	sourceOfTruth: WorkspaceSourceOfTruth;
	createdAt: string;
	updatedAt: string;
}

export interface WorkspaceWithCounts extends WorkspaceSummary {
	pageCount: number;
	assetCount: number;
}
