import type {
	ReviewEditProposalInput,
	SubmitEditProposalInput
} from '../../domain/approval/approval.schema.js';
import type { ApprovalStatus, EditProposal } from '../../domain/approval/approval.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	countPendingProposals,
	findProposalById,
	insertEditProposal,
	listProposals,
	updateProposalReviewStatus,
	type ProposalRow
} from '../repositories/approval.repo.js';
import { findPageById, findPageByPath } from '../repositories/page.repo.js';
import { getNextVersionNumber } from '../repositories/version.repo.js';
import { updatePage } from './page.service.js';

export interface ApprovalActor {
	id: string;
	name: string;
	role: string;
}

async function hydrateProposal(row: ProposalRow): Promise<EditProposal> {
	const currentPage =
		(await findPageById(row.pageId, row.workspaceId)) ??
		(await findPageByPath(row.pagePath, row.workspaceId));

	return {
		...row,
		currentContent: currentPage?.content ?? '',
		currentTitle: currentPage?.title ?? row.proposedTitle
	};
}

export async function listWorkspaceProposals(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	status: 'all' | ApprovalStatus = 'all'
): Promise<EditProposal[]> {
	const rows = await listProposals(workspaceId, status);
	return Promise.all(rows.map(hydrateProposal));
}

export async function getPendingProposalCount(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<number> {
	return countPendingProposals(workspaceId);
}

export async function submitEditProposal(
	input: SubmitEditProposalInput,
	actor: ApprovalActor,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<EditProposal> {
	const page = await findPageByPath(input.pagePath, workspaceId);
	if (!page) {
		throw new Error(`Page not found at "${input.pagePath}"`);
	}
	if (page.isLocked) {
		throw new Error('This page is locked against edit proposals');
	}

	const nextVer = await getNextVersionNumber(page.id, workspaceId);
	const baseVersionNumber = Math.max(1, nextVer - 1);

	const created = await insertEditProposal({
		workspaceId,
		pageId: page.id,
		pagePath: page.path,
		baseVersionNumber,
		proposedTitle: input.title,
		proposedDescription: input.description,
		proposedIcon: input.icon,
		proposedContent: input.content,
		proposedTags: input.tags,
		proposedPublishState: input.publishState,
		reason: input.reason || 'Proposed edit',
		authorId: actor.id,
		authorName: actor.name,
		now: new Date().toISOString()
	});

	return hydrateProposal(created);
}

export async function reviewEditProposal(
	input: ReviewEditProposalInput,
	reviewer: ApprovalActor,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<EditProposal> {
	const proposal = await findProposalById(input.proposalId, workspaceId);
	if (!proposal || proposal.workspaceId !== workspaceId) {
		throw new Error('Edit proposal not found');
	}
	if (proposal.status !== 'pending') {
		throw new Error(`Proposal has already been ${proposal.status}`);
	}

	const now = new Date().toISOString();

	if (input.decision === 'approve') {
		await updatePage(
			{
				currentPath: proposal.pagePath,
				path: proposal.pagePath,
				title: proposal.proposedTitle,
				description: proposal.proposedDescription,
				icon: proposal.proposedIcon,
				content: proposal.proposedContent,
				tags: proposal.proposedTags,
				publishState: proposal.proposedPublishState,
				reason: `Approved edit by ${proposal.authorName}${proposal.reason ? `: ${proposal.reason}` : ''}`
			},
			workspaceId
		);
	}

	const updated = await updateProposalReviewStatus(
		{
			proposalId: proposal.id,
			status: input.decision === 'approve' ? 'approved' : 'rejected',
			reviewerId: reviewer.id,
			reviewerName: reviewer.name,
			reviewNote: input.reviewNote,
			reviewedAt: now
		},
		workspaceId
	);

	return hydrateProposal(updated);
}
