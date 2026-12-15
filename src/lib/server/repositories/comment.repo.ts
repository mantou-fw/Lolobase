import type { PageComment } from '../../domain/comment/comment.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { entityId, toIdString, toIsoString } from '../db/record-id.js';

interface RawCommentRecord {
	id: unknown;
	workspace_id?: string;
	page_id: string;
	parent_id?: string | null;
	author_id?: string;
	author_name?: string;
	body: string;
	quote_text?: string;
	section_id?: string;
	is_resolved?: boolean;
	created_at?: unknown;
	updated_at?: unknown;
}

function mapRawToComment(raw: RawCommentRecord): PageComment {
	return {
		id: toIdString(raw.id),
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		pageId: raw.page_id,
		parentId: raw.parent_id ? String(raw.parent_id) : null,
		authorId: raw.author_id ?? '',
		authorName: raw.author_name || 'Local Author',
		body: raw.body,
		quoteText: raw.quote_text ?? '',
		sectionId: raw.section_id ?? '',
		isResolved: Boolean(raw.is_resolved),
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
}

export async function listCommentsByPageId(pageId: string): Promise<PageComment[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawCommentRecord[]]>(
		db,
		'SELECT * FROM page_comment WHERE page_id = $pageId ORDER BY created_at ASC;',
		{ pageId }
	);
	return (rows ?? []).map(mapRawToComment);
}

export async function listOpenDiscussions(workspaceId: string): Promise<PageComment[]> {
	const [rows] = await runQuery<[RawCommentRecord[]]>(
		await getDb(),
		'SELECT * FROM page_comment WHERE workspace_id = $workspaceId AND is_resolved = false ORDER BY updated_at DESC;',
		{ workspaceId }
	);
	return rows.map(mapRawToComment).filter((row) => !row.parentId);
}

export async function findCommentById(commentId: string): Promise<PageComment | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawCommentRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('page_comment', commentId)
	});
	const first = rows?.[0];
	return first ? mapRawToComment(first) : null;
}

export async function insertComment(input: {
	workspaceId: string;
	pageId: string;
	parentId: string | null;
	authorId: string;
	authorName: string;
	body: string;
	quoteText: string;
	sectionId: string;
	now: string;
}): Promise<PageComment> {
	const db = await getDb();
	const [rows] = await runQuery<[RawCommentRecord[]]>(
		db,
		`CREATE page_comment SET
			workspace_id = $workspaceId,
			page_id = $pageId,
			parent_id = $parentId,
			author_id = $authorId,
			author_name = $authorName,
			body = $body,
			quote_text = $quoteText,
			section_id = $sectionId,
			is_resolved = false,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{
			...input,
			parentId: input.parentId || undefined
		}
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create comment');
	return mapRawToComment(created);
}

export async function setCommentResolvedFlag(
	commentId: string,
	resolved: boolean
): Promise<PageComment> {
	const db = await getDb();
	const [rows] = await runQuery<[RawCommentRecord[]]>(
		db,
		'UPDATE $id SET is_resolved = $resolved, updated_at = $now RETURN AFTER;',
		{ id: entityId('page_comment', commentId), resolved, now: new Date().toISOString() }
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Comment not found');
	return mapRawToComment(updated);
}

export async function deleteCommentAndReplies(commentId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE page_comment WHERE parent_id = $parentId;', { parentId: commentId });
	await runQuery(db, 'DELETE $id;', { id: entityId('page_comment', commentId) });
}

export async function deleteCommentsByPageId(pageId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE page_comment WHERE page_id = $pageId;', { pageId });
}

export async function deleteCommentsByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE page_comment WHERE workspace_id = $ws;', { ws: workspaceId });
}
