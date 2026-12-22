export const DEFAULT_WORKSPACE_SLUG = 'default';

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
	docsManifest: Record<string, unknown>;
	createdAt: string;
	updatedAt: string;
}

export interface WorkspaceWithCounts extends WorkspaceSummary {
	pageCount: number;
	assetCount: number;
}
