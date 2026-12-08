export interface PageComment {
	id: string;
	workspaceId: string;
	pageId: string;
	parentId: string | null;
	authorId: string;
	authorName: string;
	body: string;
	quoteText: string;
	sectionId: string;
	isResolved: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface CommentThread {
	root: PageComment;
	replies: PageComment[];
}
