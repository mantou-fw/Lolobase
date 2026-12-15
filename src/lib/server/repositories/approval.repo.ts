import type { ApprovalStatus, EditProposal } from '../../domain/approval/approval.types.js';
import type { PublishState } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { entityId, toIdString, toIsoString } from '../db/record-id.js';

interface RawProposalRecord {
	id: unknown;
	workspace_id?: string;
	page_id: string;
	page_path: string;
	base_version_number?: number;
	proposed_title: string;
	proposed_description?: string;
	proposed_icon?: string;
	proposed_content?: string;
	proposed_tags?: string[];
	proposed_publish_state?: string;
	reason?: string;
	status?: string;
	author_id?: string;
	author_name?: string;
	reviewer_id?: string;
	reviewer_name?: string;
	review_note?: string;
	created_at?: unknown;
	reviewed_at?: string;
}

export interface ProposalRow extends Omit<EditProposal, 'currentContent' | 'currentTitle'> {}

function toStatus(raw: string | undefined): ApprovalStatus {
	if (raw === 'approved' || raw === 'rejected') return raw;
	return 'pending';
}

function toPublishState(raw: string | undefined): PublishState {
	return raw === 'draft' ? 'draft' : 'published';
}

function mapRawToProposal(raw: RawProposalRecord): ProposalRow {
	return {
		id: toIdString(raw.id),
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		pageId: raw.page_id,
		pagePath: raw.page_path,
		baseVersionNumber: Number(raw.base_version_number ?? 1),
		proposedTitle: raw.proposed_title,
		proposedDescription: raw.proposed_description ?? '',
		proposedIcon: raw.proposed_icon ?? '',
		proposedContent: raw.proposed_content ?? '',
		proposedTags: Array.isArray(raw.proposed_tags) ? raw.proposed_tags : [],
		proposedPublishState: toPublishState(raw.proposed_publish_state),
		reason: raw.reason ?? '',
		status: toStatus(raw.status),
		authorId: raw.author_id ?? '',
		authorName: raw.author_name || 'Local Author',
		reviewerId: raw.reviewer_id ?? '',
		reviewerName: raw.reviewer_name ?? '',
		reviewNote: raw.review_note ?? '',
		createdAt: toIsoString(raw.created_at),
		reviewedAt: raw.reviewed_at ?? ''
	};
}

export async function listProposals(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	status: 'all' | ApprovalStatus = 'all'
): Promise<ProposalRow[]> {
	const db = await getDb();
	if (status === 'all') {
		const [rows] = await runQuery<[RawProposalRecord[]]>(
			db,
			'SELECT * FROM edit_proposal WHERE workspace_id = $ws ORDER BY created_at DESC;',
			{ ws: workspaceId }
		);
		return (rows ?? []).map(mapRawToProposal);
	}

	const [rows] = await runQuery<[RawProposalRecord[]]>(
		db,
		'SELECT * FROM edit_proposal WHERE workspace_id = $ws AND status = $status ORDER BY created_at DESC;',
		{ ws: workspaceId, status }
	);
	return (rows ?? []).map(mapRawToProposal);
}

export type PendingReview = Pick<ProposalRow, 'id' | 'pageId' | 'pagePath' | 'authorName' | 'proposedTitle' | 'createdAt'>;

export async function pendingReviews(workspaceId: string): Promise<PendingReview[]> {
	const [rows] = await runQuery<[RawProposalRecord[]]>(
		await getDb(),
		"SELECT id, page_id, page_path, author_name, proposed_title, created_at FROM edit_proposal WHERE workspace_id = $ws AND status = 'pending' ORDER BY created_at DESC;",
		{ ws: workspaceId }
	);
	return rows.map((row) => ({
		id: toIdString(row.id), pageId: row.page_id, pagePath: row.page_path,
		authorName: row.author_name || 'Local Author', proposedTitle: row.proposed_title,
		createdAt: toIsoString(row.created_at)
	}));
}

export async function countPendingProposals(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<number> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ id: unknown }>]>(
		db,
		"SELECT id FROM edit_proposal WHERE workspace_id = $ws AND status = 'pending';",
		{ ws: workspaceId }
	);
	return rows?.length ?? 0;
}

export async function findProposalById(proposalId: string): Promise<ProposalRow | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawProposalRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('edit_proposal', proposalId)
	});
	const first = rows?.[0];
	return first ? mapRawToProposal(first) : null;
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
	now: string;
}): Promise<ProposalRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawProposalRecord[]]>(
		db,
		`CREATE edit_proposal SET
			workspace_id = $workspaceId,
			page_id = $pageId,
			page_path = $pagePath,
			base_version_number = $baseVersionNumber,
			proposed_title = $proposedTitle,
			proposed_description = $proposedDescription,
			proposed_icon = $proposedIcon,
			proposed_content = $proposedContent,
			proposed_tags = $proposedTags,
			proposed_publish_state = $proposedPublishState,
			reason = $reason,
			status = 'pending',
			author_id = $authorId,
			author_name = $authorName,
			reviewer_id = '',
			reviewer_name = '',
			review_note = '',
			created_at = $now,
			reviewed_at = ''
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to submit edit proposal');
	return mapRawToProposal(created);
}

export async function updateProposalReviewStatus(input: {
	proposalId: string;
	status: 'approved' | 'rejected';
	reviewerId: string;
	reviewerName: string;
	reviewNote: string;
	reviewedAt: string;
}): Promise<ProposalRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawProposalRecord[]]>(
		db,
		`UPDATE $id SET
			status = $status,
			reviewer_id = $reviewerId,
			reviewer_name = $reviewerName,
			review_note = $reviewNote,
			reviewed_at = $reviewedAt
		WHERE status = 'pending' RETURN AFTER;`,
		{
			id: entityId('edit_proposal', input.proposalId),
			status: input.status,
			reviewerId: input.reviewerId,
			reviewerName: input.reviewerName,
			reviewNote: input.reviewNote,
			reviewedAt: input.reviewedAt
		}
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Edit proposal not found');
	return mapRawToProposal(updated);
}

export async function deleteProposalsByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE edit_proposal WHERE workspace_id = $ws;', { ws: workspaceId });
}
