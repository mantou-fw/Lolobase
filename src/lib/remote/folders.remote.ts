import { command, query } from '$app/server';
import {
	createFolderSchema,
	deleteFolderSchema,
	renameFolderSchema
} from '#lib/domain/folder/folder.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	createFolder,
	deleteFolder,
	listWorkspaceFolders,
	renameFolder
} from '#lib/server/services/folder.service.js';
import { fetchSidebarTree } from './pages.remote.js';

export const fetchFolders = query(async () => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listWorkspaceFolders(workspace);
});

export const createFolderCommand = command(createFolderSchema, async (input) => {
	await assertPermission('folders:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await createFolder(input, workspace);
	await Promise.all([fetchFolders().refresh(), fetchSidebarTree().refresh()]);
	return created;
});

export const renameFolderCommand = command(renameFolderSchema, async (input) => {
	const actor = await assertPermission('folders:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await renameFolder(input, workspace, actor.rbacRole);
	await Promise.all([fetchFolders().refresh(), fetchSidebarTree().refresh()]);
	return result;
});

export const deleteFolderCommand = command(deleteFolderSchema, async ({ path }) => {
	await assertPermission('folders:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deleteFolder(path, workspace);
	await Promise.all([fetchFolders().refresh(), fetchSidebarTree().refresh()]);
	return result;
});
