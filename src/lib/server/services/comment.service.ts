import type { CreateCommentInput } from '../../domain/comment/comment.schema.js';
import type { CommentThread, PageComment } from '../../domain/comment/comment.types.js';
import { canAccessPage, hasPermission } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	deleteCommentAndReplies,
	findCommentById,
	insertComment,
	listCommentsByPageId,
	setCommentResolvedFlag
} from '../repositories/comment.repo.js';
import { findPageById, findPageByPath } from '../repositories/page.repo.js';

function groupIntoThreads(comments: PageComment[]): CommentThread[] {
	const roots: PageComment[] = [];
	const repliesByParent = new Map<string, PageComment[]>();

	for (const item of comments) {
		if (!item.parentId) {
			roots.push(item);
			continue;
		}
		const bucket = repliesByParent.get(item.parentId) ?? [];
		bucket.push(item);
		repliesByParent.set(item.parentId, bucket);
	}

	return roots.map((root) => ({
		root,
		replies: repliesByParent.get(root.id) ?? []
	}));
}

export async function getPageCommentThreads(
	pagePath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<CommentThread[]> {
	const page = await findPageByPath(pagePath, workspaceId);
	if (!page) return [];
	const comments = await listCommentsByPageId(page.id);
	return groupIntoThreads(comments);
}

export interface CommentActor {
	id: string;
	name: string;
	role: string;
	rbacRole?: RbacRole;
}

export async function addPageComment(
	input: CreateCommentInput,
	actor: CommentActor,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageComment> {
	const page = await findPageByPath(input.pagePath, workspaceId);
	if (!page) {
		throw new Error(`Page not found at "${input.pagePath}"`);
	}

	if (input.parentId) {
		const parent = await findCommentById(input.parentId);
		if (!parent || parent.pageId !== page.id) {
			throw new Error('Parent comment not found');
		}
	}

	return insertComment({
		workspaceId,
		pageId: page.id,
		parentId: input.parentId || null,
		authorId: actor.id,
		authorName: actor.name,
		body: input.body,
		quoteText: input.quoteText,
		sectionId: input.sectionId,
		now: new Date().toISOString()
	});
}

async function requireVisibleComment(commentId: string, workspaceId: string, role?: RbacRole) {
	const comment = await findCommentById(commentId);
	const page = comment && await findPageById(comment.pageId);
	if (!comment || comment.workspaceId !== workspaceId || page?.workspaceId !== workspaceId ||
		(role && !canAccessPage(role, 'pages:read', page.path))) {
		throw new Error('Comment not found');
	}
	return comment;
}

export async function toggleCommentResolved(
	commentId: string,
	resolved: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole
): Promise<PageComment> {
	await requireVisibleComment(commentId, workspaceId, role);
	return setCommentResolvedFlag(commentId, resolved);
}

export async function removeComment(
	commentId: string,
	actor: CommentActor,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	const existing = await requireVisibleComment(commentId, workspaceId, actor.rbacRole);

	const canModerate =
		actor.role === 'admin' || hasPermission(actor.rbacRole, 'comments:moderate');
	if (!canModerate && existing.authorId && existing.authorId !== actor.id) {
		throw new Error('Only the author or a moderator can delete this comment');
	}

	await deleteCommentAndReplies(existing.id);
	return { deletedId: existing.id };
}
