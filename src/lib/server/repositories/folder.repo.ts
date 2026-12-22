import { and, asc, eq } from 'drizzle-orm';
import type { FolderItem } from '../../domain/folder/folder.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { isValidUuid } from '../db/record-id.js';
import { folders, type FolderRow } from '../db/schema.js';
import {
	findWorkspaceScope,
	openWorkspaceScope
} from './workspace-scope.js';

function toDate(value: string | Date): Date {
	const parsed = value instanceof Date ? value : new Date(value);
	return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function mapRowToFolder(row: FolderRow, workspaceSlug: string): FolderItem {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		path: row.path,
		label: row.label ?? '',
		icon: row.icon ?? '',
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	};
}

export async function listFolders(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<FolderItem[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(folders)
		.where(eq(folders.workspaceId, wsUuid))
		.orderBy(asc(folders.path));
	return rows.map((row) => mapRowToFolder(row, workspaceId));
}

export async function findFolderByPath(
	folderPath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<FolderItem | null> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(folders)
		.where(and(eq(folders.workspaceId, wsUuid), eq(folders.path, folderPath)))
		.limit(1);
	return row ? mapRowToFolder(row, workspaceId) : null;
}

export async function insertFolder(input: {
	workspaceId: string;
	path: string;
	label: string;
	icon: string;
	now: string;
}): Promise<FolderItem> {
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	const now = toDate(input.now);
	const [created] = await db
		.insert(folders)
		.values({
			workspaceId: wsUuid,
			path: input.path,
			label: input.label,
			icon: input.icon,
			createdAt: now,
			updatedAt: now
		})
		.returning();
	if (!created) throw new Error('Failed to create folder');
	return mapRowToFolder(created, input.workspaceId);
}

export async function updateFolderRecord(
	input: {
		id: string;
		path: string;
		label: string;
		now: string;
	},
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<FolderItem> {
	if (!isValidUuid(input.id)) throw new Error('Folder not found');
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const [updated] = await db
		.update(folders)
		.set({
			path: input.path,
			label: input.label,
			updatedAt: toDate(input.now)
		})
		.where(and(eq(folders.id, input.id), eq(folders.workspaceId, wsUuid)))
		.returning();
	if (!updated) throw new Error('Folder not found');
	return mapRowToFolder(updated, workspaceId);
}

export async function deleteFolderById(
	folderId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(folderId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(folders)
		.where(and(eq(folders.id, folderId), eq(folders.workspaceId, wsUuid)));
}

export async function deleteFoldersByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(folders).where(eq(folders.workspaceId, wsUuid));
}
