export type PublishState = 'published' | 'draft';

export type VersionAction = 'created' | 'updated' | 'moved' | 'restored';

export interface PageTocItem {
	id: string;
	text: string;
	depth: number;
}

export interface PageSummary {
	id: string;
	path: string;
	title: string;
	description: string;
	icon: string;
	tags: string[];
	publishState: PublishState;
	isPinned: boolean;
	isLocked: boolean;
	updatedAt: string;
	createdAt: string;
}

export interface PageLinkRef {
	id: string;
	path: string;
	title: string;
	description: string;
}

export interface PageDetail extends PageSummary {
	/** Workspace slug (tenant) that owns this page; used for raw Markdown links. */
	workspaceSlug: string;
	content: string;
	renderedHtml: string;
	toc: PageTocItem[];
	wordCount: number;
	readingTimeMinutes: number;
	versionCount: number;
	outboundLinks: PageLinkRef[];
	backlinks: PageLinkRef[];
}

export interface PageVersion {
	id: string;
	pageId: string;
	versionNumber: number;
	action: VersionAction;
	path: string;
	title: string;
	description: string;
	content: string;
	tags: string[];
	reason: string;
	createdAt: string;
}

export interface PageDiffLine {
	type: 'same' | 'added' | 'removed';
	content: string;
	leftLine: number | null;
	rightLine: number | null;
}

export interface PageDiffSummary {
	added: number;
	removed: number;
	unchanged: number;
}

export interface TreeNode {
	name: string;
	label: string;
	path: string;
	kind: 'folder' | 'page';
	icon: string;
	isPinned: boolean;
	publishState?: PublishState;
	pageId?: string;
	children: TreeNode[];
}

export interface SearchResult {
	id: string;
	path: string;
	title: string;
	description: string;
	tags: string[];
	publishState: PublishState;
	snippet: string;
	score: number;
	matchType?: 'exact' | 'bm25' | 'fuzzy' | 'all';
	matchedTerms?: string[];
	updatedAt: string;
}
