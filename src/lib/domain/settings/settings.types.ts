export interface WorkspaceSettings {
	siteTitle: string;
	siteDescription: string;
	homePath: string;
	showDraftsInSidebar: boolean;
	requireApprovalForEdits: boolean;
	updatedAt: string;
}

export interface WorkspaceStats {
	pageCount: number;
	publishedCount: number;
	draftCount: number;
	tagCount: number;
	versionCount: number;
	assetCount: number;
	linkCount: number;
}

export interface AuthStatus {
	passphraseEnabled: boolean;
	isAuthenticated: boolean;
}
