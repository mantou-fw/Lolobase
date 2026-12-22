import type { PublishState } from '../page/page.types.js';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface EditProposal {
	id: string;
	workspaceId: string;
	pageId: string;
	pagePath: string;
	currentContent: string;
	currentTitle: string;
	baseVersionNumber: number;
	proposedTitle: string;
	proposedDescription: string;
	proposedIcon: string;
	proposedContent: string;
	proposedTags: string[];
	proposedPublishState: PublishState;
	reason: string;
	status: ApprovalStatus;
	authorId: string;
	authorName: string;
	reviewerId: string;
	reviewerName: string;
	reviewNote: string;
	source: string;
	sourceKey: string;
	sourceMetadata: Record<string, unknown>;
	createdAt: string;
	reviewedAt: string;
}
