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
import { findAllPages, findPageByPath } from '../repositories/page.repo.js';
import { movePagePath } from './page.service.js';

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
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ path: string; movedPages: number }> {
	if (input.fromPath === input.toPath && !input.label) {
		return { path: input.toPath, movedPages: 0 };
	}

	const now = new Date().toISOString();
	const newLabel = input.label || formatSegmentLabel(getPathSlug(input.toPath));
	const existing = await findFolderByPath(input.fromPath, workspaceId);

	if (input.fromPath !== input.toPath) {
		const targetCollision = await findFolderByPath(input.toPath, workspaceId);
		if (targetCollision) {
			throw new Error(`Target folder "${input.toPath}" already exists`);
		}
	}

	if (existing) {
		await updateFolderRecord(
			{
				id: existing.id,
				path: input.toPath,
				label: newLabel,
				now
			},
			workspaceId
		);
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
	if (input.fromPath !== input.toPath) {
		const prefix = `${input.fromPath}/`;
		const [allFolders, allPages] = await Promise.all([
			listFolders(workspaceId),
			findAllPages(workspaceId)
		]);

		for (const childFolder of allFolders) {
			if (!childFolder.path.startsWith(prefix)) continue;
			const nextChildPath = `${input.toPath}/${childFolder.path.slice(prefix.length)}`;
			await updateFolderRecord(
				{
					id: childFolder.id,
					path: nextChildPath,
					label: childFolder.label,
					now
				},
				workspaceId
			);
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
		findAllPages(workspaceId),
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
		await deleteFolderById(folder.id, workspaceId);
	}

	return { deletedPath: folderPath };
}
