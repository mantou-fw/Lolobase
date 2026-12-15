import { serial } from '../db/serial.js';
import type {
	ReviewEditProposalInput,
	SubmitEditProposalInput
} from '../../domain/approval/approval.schema.js';
import type { ApprovalStatus, EditProposal } from '../../domain/approval/approval.types.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	countPendingProposals,
	pendingReviews,
	findProposalById,
	insertEditProposal,
	listProposals,
	updateProposalReviewStatus,
	type ProposalRow
} from '../repositories/approval.repo.js';
import { findPageSummaries, findPagesByPaths, findPageByPath, type PageRow } from '../repositories/page.repo.js';
import { getNextVersionNumber } from '../repositories/version.repo.js';
import { updatePage } from './page.service.js';

export interface ApprovalActor {
	id: string;
	name: string;
	role: string;
	rbacRole?: RbacRole;
}

function hydrateProposal(row: ProposalRow, currentPage: PageRow): EditProposal {
	return {
		...row,
		currentContent: currentPage.content,
		currentTitle: currentPage.title
	};
}

export async function listWorkspaceProposals(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	status: 'all' | ApprovalStatus = 'all',
	role?: RbacRole
): Promise<EditProposal[]> {
	const rows = (await listProposals(workspaceId, status))
		.filter((row) => !role || canAccessPage(role, 'pages:read', row.pagePath));
	const pages = await findPagesByPaths([...new Set(rows.map((r) => r.pagePath))], workspaceId);
	const byId = new Map(pages.map((page) => [page.id, page]));
	return rows.flatMap((row) => {
		const page = byId.get(row.pageId);
		return page && page.path === row.pagePath ? [hydrateProposal(row, page)] : [];
	});
}

export async function getPendingProposalCount(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole
): Promise<number> {
	if (!role) return countPendingProposals(workspaceId);
	const rows = await pendingReviews(workspaceId);
	if (!rows.length) return 0;
	const pages = await findPageSummaries(workspaceId);
	const byId = new Map(pages.map((page) => [page.id, page.path]));
	return rows.filter((row) => byId.get(row.pageId) === row.pagePath &&
		canAccessPage(role, 'pages:read', row.pagePath)).length;
}

export async function submitEditProposal(
	input: SubmitEditProposalInput,
	actor: ApprovalActor,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<EditProposal> {
	const page = await findPageByPath(input.pagePath, workspaceId);
	if (!page || (actor.rbacRole && !canAccessPage(actor.rbacRole, 'pages:read', page.path))) {
		throw new Error(`Page not found at "${input.pagePath}"`);
	}
	if (page.isLocked) {
		throw new Error('This page is locked against edit proposals');
	}

	const nextVer = await getNextVersionNumber(page.id);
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

	return hydrateProposal(created, page);
}

export async function reviewEditProposal(
	input: ReviewEditProposalInput,
	reviewer: ApprovalActor,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<EditProposal> {
	return serial('review:' + input.proposalId, () => reviewPending(input, reviewer, workspaceId));
}

async function reviewPending(
	input: ReviewEditProposalInput,
	reviewer: ApprovalActor,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<EditProposal> {
	const proposal = await findProposalById(input.proposalId);
	if (!proposal || proposal.workspaceId !== workspaceId) {
		throw new Error('Edit proposal not found');
	}
	const page = await findPageByPath(proposal.pagePath, workspaceId);
	if (!page || page.id !== proposal.pageId ||
		(reviewer.rbacRole && !canAccessPage(reviewer.rbacRole, 'pages:read', page.path))) {
		throw new Error('Edit proposal not found');
	}
	if (proposal.status !== 'pending') {
		throw new Error(`Proposal has already been ${proposal.status}`);
	}

	const now = new Date().toISOString();

	let current = page;
	if (input.decision === 'approve') {
		const approved = await updatePage(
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
			workspaceId,
			reviewer.rbacRole,
			proposal
		);
		current = { ...page, content: approved.content, title: approved.title };
	}

	const updated = await updateProposalReviewStatus({
		proposalId: proposal.id,
		status: input.decision === 'approve' ? 'approved' : 'rejected',
		reviewerId: reviewer.id,
		reviewerName: reviewer.name,
		reviewNote: input.reviewNote,
		reviewedAt: now
	});

	return hydrateProposal(updated, current);
}
