import { and, asc, eq } from 'drizzle-orm';
import type { PageComment } from '../../domain/comment/comment.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { isValidUuid } from '../db/record-id.js';
import { comments, pages, type CommentRow as CommentTableRow } from '../db/schema.js';
import { findWorkspaceScope, openWorkspaceScope } from './workspace-scope.js';

function toNullableUuid(value: string | null | undefined): string | null {
	return value && isValidUuid(value) ? value : null;
}

function mapRowToComment(row: CommentTableRow, workspaceSlug: string): PageComment {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		pageId: row.pageId,
		parentId: row.parentId ?? null,
		authorId: row.authorId ?? '',
		authorName: row.authorName || 'Local Author',
		body: row.body,
		quoteText: row.quoteText ?? '',
		sectionId: row.sectionId ?? '',
		isResolved: Boolean(row.isResolved),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	};
}

export async function listCommentsByPageId(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageComment[]> {
	if (!isValidUuid(pageId)) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(comments)
		.where(and(eq(comments.workspaceId, wsUuid), eq(comments.pageId, pageId)))
		.orderBy(asc(comments.createdAt));
	return rows.map((row) => mapRowToComment(row, workspaceId));
}

export async function findCommentById(
	commentId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageComment | null> {
	if (!isValidUuid(commentId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(comments)
		.where(and(eq(comments.workspaceId, wsUuid), eq(comments.id, commentId)))
		.limit(1);
	return row ? mapRowToComment(row, workspaceId) : null;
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
	if (!isValidUuid(input.pageId)) throw new Error('Page not found');
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	const [page] = await db
		.select({ id: pages.id })
		.from(pages)
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, input.pageId)))
		.limit(1);
	if (!page) throw new Error('Page not found');

	const now = new Date(input.now);
	let parentId = toNullableUuid(input.parentId);
	if (parentId) {
		const [parent] = await db
			.select({ id: comments.id, pageId: comments.pageId })
			.from(comments)
			.where(and(eq(comments.workspaceId, wsUuid), eq(comments.id, parentId)))
			.limit(1);
		if (!parent || parent.pageId !== input.pageId) {
			throw new Error('Parent comment not found in the same workspace/page');
		}
		parentId = parent.id;
	}
	const [created] = await db
		.insert(comments)
		.values({
			workspaceId: wsUuid,
			pageId: input.pageId,
			parentId,
			authorId: toNullableUuid(input.authorId),
			authorName: input.authorName,
			body: input.body,
			quoteText: input.quoteText,
			sectionId: input.sectionId,
			isResolved: false,
			createdAt: now,
			updatedAt: now
		})
		.returning();
	if (!created) throw new Error('Failed to create comment');
	return mapRowToComment(created, input.workspaceId);
}

export async function setCommentResolvedFlag(
	commentId: string,
	resolved: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageComment> {
	if (!isValidUuid(commentId)) throw new Error('Comment not found');
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) throw new Error('Comment not found');
	const [updated] = await db
		.update(comments)
		.set({ isResolved: resolved, updatedAt: new Date() })
		.where(and(eq(comments.workspaceId, wsUuid), eq(comments.id, commentId)))
		.returning();
	if (!updated) throw new Error('Comment not found');
	return mapRowToComment(updated, workspaceId);
}

export async function deleteCommentAndReplies(
	commentId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(commentId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	// parent_id FK has ON DELETE CASCADE, so deleting the root removes replies atomically.
	await db
		.delete(comments)
		.where(and(eq(comments.workspaceId, wsUuid), eq(comments.id, commentId)));
}

export async function deleteCommentsByPageId(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(pageId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(comments)
		.where(and(eq(comments.workspaceId, wsUuid), eq(comments.pageId, pageId)));
}

export async function deleteCommentsByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(comments).where(eq(comments.workspaceId, wsUuid));
}
