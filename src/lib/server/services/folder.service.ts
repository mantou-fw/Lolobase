import type { CreateFolderInput, RenameFolderInput } from '../../domain/folder/folder.schema.js';
import type { FolderItem } from '../../domain/folder/folder.types.js';
import { formatSegmentLabel, getPathSlug } from '../../domain/page/page-path.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	deleteFolderById,
	findFolderByPath,
	insertFolder,
	listFolders,
	updateFolderRecord
} from '../repositories/folder.repo.js';
import { findPageSummaries, findPageByPath } from '../repositories/page.repo.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import { assertDirectEditsAllowed, movePagePath } from './page.service.js';

export async function listWorkspaceFolders(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<FolderItem[]> {
	return listFolders(workspaceId);
}

export async function createFolder(
	input: CreateFolderInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<FolderItem> {
	const existingFolder = await findFolderByPath(input.path, workspaceId);
	if (existingFolder) {
		throw new Error(`Folder "${input.path}" already exists`);
	}

	const pageCollision = await findPageByPath(input.path, workspaceId);
	if (pageCollision) {
		throw new Error(`A page already exists at "${input.path}"`);
	}

	const label = input.label || formatSegmentLabel(getPathSlug(input.path));
	return insertFolder({
		workspaceId,
		path: input.path,
		label,
		icon: input.icon,
		now: new Date().toISOString()
	});
}

export async function renameFolder(
	input: RenameFolderInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole
): Promise<{ path: string; movedPages: number }> {
	if (input.fromPath === input.toPath && !input.label) {
		return { path: input.toPath, movedPages: 0 };
	}

	const now = new Date().toISOString();
	const newLabel = input.label || formatSegmentLabel(getPathSlug(input.toPath));
	const existing = await findFolderByPath(input.fromPath, workspaceId);

	const prefix = input.fromPath + '/';
	const moving = input.fromPath !== input.toPath;
	const [allFolders, allPages] = moving
		? await Promise.all([listFolders(workspaceId), findPageSummaries(workspaceId)])
		: [[], []];
	if (moving) {
		if (input.toPath.startsWith(prefix)) throw new Error('Cannot move a folder into itself');
		const occupied = new Set([...allFolders, ...allPages].map((row) => row.path));
		if (occupied.has(input.toPath)) throw new Error('Target path already exists');
		for (const row of [...allFolders, ...allPages]) {
			if (!row.path.startsWith(prefix)) continue;
			const target = input.toPath + '/' + row.path.slice(prefix.length);
			if (occupied.has(target)) throw new Error('Conflicting child path');
			if ('isLocked' in row && (row.isLocked || (role && (
				!canAccessPage(role, 'pages:manage', row.path) ||
				!canAccessPage(role, 'pages:read', row.path) ||
				!canAccessPage(role, 'pages:write', target)
			)))) throw new Error('Cannot move a locked or restricted page');
		}
		if (role && allPages.some((page) => page.path.startsWith(prefix))) {
			await assertDirectEditsAllowed(workspaceId, role);
		}
	}

	if (existing) {
		await updateFolderRecord({
			id: existing.id,
			path: input.toPath,
			label: newLabel,
			now
		});
	} else {
		await insertFolder({
			workspaceId,
			path: input.toPath,
			label: newLabel,
			icon: '',
			now
		});
	}

	let movedPages = 0;
	if (moving) {
		for (const childFolder of allFolders) {
			if (!childFolder.path.startsWith(prefix)) continue;
			const nextChildPath = `${input.toPath}/${childFolder.path.slice(prefix.length)}`;
			await updateFolderRecord({
				id: childFolder.id,
				path: nextChildPath,
				label: childFolder.label,
				now
			});
		}

		for (const page of allPages) {
			if (!page.path.startsWith(prefix)) continue;
			const nextPagePath = `${input.toPath}/${page.path.slice(prefix.length)}`;
			await movePagePath(page.path, nextPagePath, workspaceId);
			movedPages += 1;
		}
	}

	return { path: input.toPath, movedPages };
}

export async function deleteFolder(
	folderPath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedPath: string }> {
	const prefix = `${folderPath}/`;
	const [allPages, allFolders] = await Promise.all([
		findPageSummaries(workspaceId),
		listFolders(workspaceId)
	]);

	const hasPagesInside = allPages.some((page) => page.path.startsWith(prefix));
	if (hasPagesInside) {
		throw new Error('Move or delete pages inside this folder before removing it');
	}

	const toDelete = allFolders.filter(
		(folder) => folder.path === folderPath || folder.path.startsWith(prefix)
	);
	if (toDelete.length === 0) {
		throw new Error(`Folder "${folderPath}" not found`);
	}

	for (const folder of toDelete) {
		await deleteFolderById(folder.id);
	}

	return { deletedPath: folderPath };
}
