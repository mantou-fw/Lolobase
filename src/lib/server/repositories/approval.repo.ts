import { and, desc, eq, sql } from 'drizzle-orm';
import type { ApprovalStatus, EditProposal } from '../../domain/approval/approval.types.js';
import type { PublishState } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { isValidUuid } from '../db/record-id.js';
import { approvals, pages, type ApprovalRow as ApprovalTableRow } from '../db/schema.js';
import type { DbTransaction } from '../db/client.js';
import {
	findWorkspaceScope,
	openWorkspaceScope,
	resolveWorkspaceIdBySlug
} from './workspace-scope.js';

export interface ProposalRow extends Omit<EditProposal, 'currentContent' | 'currentTitle'> {}

function toNullableUuid(value: string | null | undefined): string | null {
	return value && isValidUuid(value) ? value : null;
}

function toStatus(raw: string | undefined): ApprovalStatus {
	if (raw === 'approved' || raw === 'rejected') return raw;
	return 'pending';
}

function toPublishState(raw: string | undefined): PublishState {
	return raw === 'draft' ? 'draft' : 'published';
}

function mapRowToProposal(row: ApprovalTableRow, workspaceSlug: string): ProposalRow {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		pageId: row.pageId ?? '',
		pagePath: row.pageSlug,
		baseVersionNumber: Number(row.baseVersionNumber ?? 1),
		proposedTitle: row.proposedTitle,
		proposedDescription: row.proposedDescription ?? '',
		proposedIcon: row.proposedIcon ?? '',
		proposedContent: row.proposedContent ?? '',
		proposedTags: Array.isArray(row.proposedTags) ? row.proposedTags : [],
		proposedPublishState: toPublishState(row.proposedStatus),
		reason: row.reason ?? '',
		status: toStatus(row.status),
		authorId: row.authorId ?? '',
		authorName: row.authorName || 'Local Author',
		reviewerId: row.reviewerId ?? '',
		reviewerName: row.reviewerName ?? '',
		reviewNote: row.reviewNote ?? '',
		source: row.source ?? '',
		sourceKey: row.sourceKey ?? '',
		sourceMetadata:
			row.sourceMetadata && typeof row.sourceMetadata === 'object' && !Array.isArray(row.sourceMetadata)
				? row.sourceMetadata
				: {},
		createdAt: row.createdAt.toISOString(),
		reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : ''
	};
}

export async function listProposals(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	status: 'all' | ApprovalStatus = 'all'
): Promise<ProposalRow[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const conditions =
		status === 'all'
			? eq(approvals.workspaceId, wsUuid)
			: and(eq(approvals.workspaceId, wsUuid), eq(approvals.status, status));
	const rows = await db
		.select()
		.from(approvals)
		.where(conditions)
		.orderBy(desc(approvals.createdAt));
	return rows.map((row) => mapRowToProposal(row, workspaceId));
}

export async function countPendingProposals(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<number> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return 0;
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(approvals)
		.where(and(eq(approvals.workspaceId, wsUuid), eq(approvals.status, 'pending')));
	return Number(row?.count ?? 0);
}

export async function findProposalById(
	proposalId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<ProposalRow | null> {
	if (!isValidUuid(proposalId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(approvals)
		.where(and(eq(approvals.workspaceId, wsUuid), eq(approvals.id, proposalId)))
		.limit(1);
	return row ? mapRowToProposal(row, workspaceId) : null;
}

export async function findProposalBySourceKey(
	sourceKey: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<ProposalRow | null> {
	if (!sourceKey) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(approvals)
		.where(
			and(
				eq(approvals.workspaceId, wsUuid),
				eq(approvals.sourceKey, sourceKey)
			)
		)
		.limit(1);
	return row ? mapRowToProposal(row, workspaceId) : null;
}

export async function insertEditProposal(input: {
	workspaceId: string;
	pageId: string;
	pagePath: string;
	baseVersionNumber: number;
	proposedTitle: string;
	proposedDescription: string;
	proposedIcon: string;
	proposedContent: string;
	proposedTags: string[];
	proposedPublishState: PublishState;
	reason: string;
	authorId: string;
	authorName: string;
	source?: string;
	sourceKey?: string;
	sourceMetadata?: Record<string, unknown>;
	now: string;
}): Promise<ProposalRow> {
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	let resolvedPageId: string | null = null;
	if (isValidUuid(input.pageId)) {
		const [page] = await db
			.select({ id: pages.id })
			.from(pages)
			.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, input.pageId)))
			.limit(1);
		if (!page) throw new Error('Page not found');
		resolvedPageId = page.id;
	}
	const [created] = await db
		.insert(approvals)
		.values({
			workspaceId: wsUuid,
			pageId: resolvedPageId,
			pageSlug: input.pagePath,
			baseVersionNumber: input.baseVersionNumber,
			proposedTitle: input.proposedTitle,
			proposedDescription: input.proposedDescription,
			proposedIcon: input.proposedIcon,
			proposedContent: input.proposedContent,
			proposedTags: input.proposedTags,
			proposedStatus: input.proposedPublishState,
			reason: input.reason,
			status: 'pending',
			authorId: toNullableUuid(input.authorId),
			authorName: input.authorName,
			reviewerId: null,
			reviewerName: '',
			reviewNote: '',
			source: input.source ?? '',
			sourceKey: input.sourceKey || null,
			sourceMetadata: input.sourceMetadata ?? {},
			createdAt: new Date(input.now),
			reviewedAt: null
		})
		.returning();
	if (!created) throw new Error('Failed to submit edit proposal');
	return mapRowToProposal(created, input.workspaceId);
}

async function updateProposalReviewStatusWithTx(
	executor: DbTransaction,
	input: {
		proposalId: string;
		status: 'approved' | 'rejected';
		reviewerId: string;
		reviewerName: string;
		reviewNote: string;
		reviewedAt: string;
	},
	workspaceId: string
): Promise<ProposalRow> {
	if (!isValidUuid(input.proposalId)) throw new Error('Edit proposal not found');
	const wsUuid = await resolveWorkspaceIdBySlug(executor, workspaceId);
	if (!wsUuid) throw new Error('Edit proposal not found');
	const [updated] = await executor
		.update(approvals)
		.set({
			status: input.status,
			reviewerId: toNullableUuid(input.reviewerId),
			reviewerName: input.reviewerName,
			reviewNote: input.reviewNote,
			reviewedAt: new Date(input.reviewedAt)
		})
		.where(
			and(
				eq(approvals.workspaceId, wsUuid),
				eq(approvals.id, input.proposalId),
				eq(approvals.status, 'pending')
			)
		)
		.returning();
	if (!updated) {
		const [existing] = await executor
			.select({ status: approvals.status })
			.from(approvals)
			.where(and(eq(approvals.workspaceId, wsUuid), eq(approvals.id, input.proposalId)))
			.limit(1);
		if (!existing) throw new Error('Edit proposal not found');
		throw new Error(`Edit proposal has already been ${existing.status}`);
	}
	return mapRowToProposal(updated, workspaceId);
}

export async function updateProposalReviewStatusTx(
	tx: DbTransaction,
	input: {
		proposalId: string;
		status: 'approved' | 'rejected';
		reviewerId: string;
		reviewerName: string;
		reviewNote: string;
		reviewedAt: string;
	},
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<ProposalRow> {
	return updateProposalReviewStatusWithTx(tx, input, workspaceId);
}

export async function updateProposalReviewStatus(
	input: {
		proposalId: string;
		status: 'approved' | 'rejected';
		reviewerId: string;
		reviewerName: string;
		reviewNote: string;
		reviewedAt: string;
	},
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<ProposalRow> {
	if (!isValidUuid(input.proposalId)) throw new Error('Edit proposal not found');
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) throw new Error('Edit proposal not found');
	const [updated] = await db
		.update(approvals)
		.set({
			status: input.status,
			reviewerId: toNullableUuid(input.reviewerId),
			reviewerName: input.reviewerName,
			reviewNote: input.reviewNote,
			reviewedAt: new Date(input.reviewedAt)
		})
		.where(
			and(
				eq(approvals.workspaceId, wsUuid),
				eq(approvals.id, input.proposalId),
				eq(approvals.status, 'pending')
			)
		)
		.returning();
	if (!updated) {
		const [existing] = await db
			.select({ status: approvals.status })
			.from(approvals)
			.where(and(eq(approvals.workspaceId, wsUuid), eq(approvals.id, input.proposalId)))
			.limit(1);
		if (!existing) throw new Error('Edit proposal not found');
		throw new Error(`Edit proposal has already been ${existing.status}`);
	}
	return mapRowToProposal(updated, workspaceId);
}

export async function deleteProposalsByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(approvals).where(eq(approvals.workspaceId, wsUuid));
}
