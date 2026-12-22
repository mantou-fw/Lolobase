import type {
	ReviewEditProposalInput,
	SubmitEditProposalInput
} from '../../domain/approval/approval.schema.js';
import type { ApprovalStatus, EditProposal } from '../../domain/approval/approval.types.js';
import { extractInternalLinks } from '../../domain/page/page-links.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { withTx, type DbTransaction } from '../db/client.js';
import { and, eq, sql } from 'drizzle-orm';
import { pages, pageVersions } from '../db/schema.js';
import {
	countPendingProposals,
	findProposalById,
	insertEditProposal,
	listProposals,
	updateProposalReviewStatusTx,
	type ProposalRow
} from '../repositories/approval.repo.js';
import {
	findPageById,
	findPageByPath,
	insertPageRecordTx,
	updatePageRecordTx
} from '../repositories/page.repo.js';
import { getNextVersionNumber } from '../repositories/version.repo.js';
import { resolveWorkspaceIdBySlug } from '../repositories/workspace-scope.js';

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
	const updated = await withTx(async (tx) => {
		const txTyped = tx as DbTransaction;
		const wsUuid = await resolveWorkspaceIdBySlug(txTyped, workspaceId);
		if (!wsUuid) throw new Error('Workspace not found');
		if (input.decision === 'reject') {
			// Rejecting must work even when the target page was deleted, locked, or changed.
			return updateProposalReviewStatusTx(
				txTyped,
				{
					proposalId: proposal.id,
					status: 'rejected',
					reviewerId: reviewer.id,
					reviewerName: reviewer.name,
					reviewNote: input.reviewNote,
					reviewedAt: now
				},
				workspaceId
			);
		}
		const pageConditions = proposal.pageId
			? and(eq(pages.workspaceId, wsUuid), eq(pages.id, proposal.pageId))
			: and(eq(pages.workspaceId, wsUuid), eq(pages.slug, proposal.pagePath));
		const [page] = await txTyped
			.select()
			.from(pages)
			.where(pageConditions)
			.limit(1)
			.for('update');
		if (!page && (proposal.pageId || proposal.baseVersionNumber !== 0)) {
			throw new Error(`Page not found at "${proposal.pagePath}"`);
		}
		const currentVersion = page
			? Number(
					(
						await txTyped
							.select({
								maxVersion: sql<number>`coalesce(max(${pageVersions.versionNumber}), 0)::int`
							})
							.from(pageVersions)
							.where(
								and(
									eq(pageVersions.workspaceId, wsUuid),
									eq(pageVersions.pageId, page.id)
								)
							)
					)[0]?.maxVersion ?? 0
				)
			: 0;
		if (currentVersion !== proposal.baseVersionNumber) {
			throw new Error(
				`Edit proposal is stale: it was based on version ${proposal.baseVersionNumber}, ` +
					`but the page is now at version ${currentVersion}. Re-submit the proposal against the latest content.`
			);
		}

		const reviewed = await updateProposalReviewStatusTx(
			txTyped,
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

		if (input.decision === 'approve') {
			if (page) {
				if (page.isLocked) {
					throw new Error('This page is locked for editing');
				}
				await updatePageRecordTx(txTyped, {
					workspaceId,
					id: page.id,
					path: page.slug,
					title: proposal.proposedTitle,
					description: proposal.proposedDescription,
					icon: proposal.proposedIcon,
					content: proposal.proposedContent,
					tags: proposal.proposedTags,
					publishState: proposal.proposedPublishState,
					outboundTargets: extractInternalLinks(proposal.proposedContent),
					now,
					action: 'updated',
					reason: `Approved edit by ${proposal.authorName}${proposal.reason ? `: ${proposal.reason}` : ''}`
				});
			} else {
				await insertPageRecordTx(txTyped, {
					workspaceId,
					path: proposal.pagePath,
					title: proposal.proposedTitle,
					description: proposal.proposedDescription,
					icon: proposal.proposedIcon,
					content: proposal.proposedContent,
					tags: proposal.proposedTags,
					publishState: proposal.proposedPublishState,
					outboundTargets: extractInternalLinks(proposal.proposedContent),
					now,
					reason: `Approved edit by ${proposal.authorName}${proposal.reason ? `: ${proposal.reason}` : ''}`,
					visibility:
						proposal.sourceMetadata?.visibility === 'public' ||
						proposal.sourceMetadata?.visibility === 'private' ||
						proposal.sourceMetadata?.visibility === 'workspace'
							? proposal.sourceMetadata.visibility
							: 'workspace'
				});
			}
		}

		return reviewed;
	});

	return hydrateProposal(updated);
}
