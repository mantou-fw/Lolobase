import { command, query } from '$app/server';
import {
	createCommentSchema,
	deleteCommentSchema,
	resolveCommentSchema
} from '#lib/domain/comment/comment.schema.js';
import { pagePathSchema } from '#lib/domain/page/page.schema.js';
import { assertPagePermission, assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	addPageComment,
	getPageCommentThreads,
	removeComment,
	toggleCommentResolved
} from '#lib/server/services/comment.service.js';

export const fetchPageComments = query(pagePathSchema, async (pagePath) => {
	await assertPermission('comments:read');
	await assertPagePermission('pages:read', pagePath);
	const workspace = await resolveActiveWorkspaceSlug();
	return getPageCommentThreads(pagePath, workspace);
});

export const createCommentCommand = command(createCommentSchema, async (input) => {
	const actor = await assertPermission('comments:write');
	const workspace = await resolveActiveWorkspaceSlug();
	await assertPagePermission('pages:read', input.pagePath);
	const created = await addPageComment(input, actor, workspace);
	await fetchPageComments(input.pagePath).refresh();
	return created;
});

export const resolveCommentCommand = command(resolveCommentSchema, async ({ commentId, resolved }) => {
	const actor = await assertPermission('comments:write');
	return toggleCommentResolved(commentId, resolved, await resolveActiveWorkspaceSlug(), actor.rbacRole);
});

export const deleteCommentCommand = command(deleteCommentSchema, async ({ commentId }) => {
	const actor = await assertPermission('comments:write');
	return removeComment(commentId, actor, await resolveActiveWorkspaceSlug());
});
