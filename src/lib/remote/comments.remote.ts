import { command, query } from '$app/server';
import {
	createCommentSchema,
	deleteCommentSchema,
	resolveCommentSchema
} from '#lib/domain/comment/comment.schema.js';
import { pagePathSchema } from '#lib/domain/page/page.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	addPageComment,
	getPageCommentThreads,
	removeComment,
	toggleCommentResolved
} from '#lib/server/services/comment.service.js';

export const fetchPageComments = query(pagePathSchema, async (pagePath) => {
	const actor = await assertPermission('comments:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getPageCommentThreads(pagePath, workspace, actor.rbacRole);
});

export const createCommentCommand = command(createCommentSchema, async (input) => {
	const actor = await assertPermission('comments:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await addPageComment(input, actor, workspace);
	await fetchPageComments(input.pagePath).refresh();
	return created;
});

export const resolveCommentCommand = command(resolveCommentSchema, async ({ commentId, resolved }) => {
	const actor = await assertPermission('comments:write');
	const workspace = await resolveActiveWorkspaceSlug();
	return toggleCommentResolved(commentId, resolved, actor, workspace);
});

export const deleteCommentCommand = command(deleteCommentSchema, async ({ commentId }) => {
	const actor = await assertPermission('comments:write');
	const workspace = await resolveActiveWorkspaceSlug();
	return removeComment(commentId, actor, workspace);
});
