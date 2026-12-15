import { command, query } from '$app/server';
import { z } from 'zod';
import { deleteTagSchema, renameTagSchema } from '#lib/domain/tag/tag.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	deleteTagAcrossPages,
	listPagesByTags,
	listTagsWithCounts,
	renameTagAcrossPages
} from '#lib/server/services/tag.service.js';

export const fetchAllTags = query(async () => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listTagsWithCounts(workspace, actor.rbacRole);
});

export const fetchPagesByTags = query(z.array(z.string()), async (tags) => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listPagesByTags(tags, workspace, actor.rbacRole);
});

export const renameTagCommand = command(renameTagSchema, async ({ fromTag, toTag }) => {
	const actor = await assertPermission('pages:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await renameTagAcrossPages(fromTag, toTag, workspace, actor.rbacRole);
	await fetchAllTags().refresh();
	return result;
});

export const deleteTagCommand = command(deleteTagSchema, async ({ tag }) => {
	const actor = await assertPermission('pages:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deleteTagAcrossPages(tag, workspace, actor.rbacRole);
	await fetchAllTags().refresh();
	return result;
});
