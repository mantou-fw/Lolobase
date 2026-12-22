import type { FolderItem } from '../../domain/folder/folder.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/surreal/bootstrap.js';
import { runQuery } from '../db/surreal/client.js';
import { toIdString, toIsoString, toRecordId } from '../db/surreal/record-id.js';

interface RawFolderRecord {
	id: unknown;
	workspace_id?: string;
	path: string;
	label?: string;
	icon?: string;
	created_at?: unknown;
	updated_at?: unknown;
}

function mapRawToFolder(raw: RawFolderRecord): FolderItem {
	return {
		id: toIdString(raw.id),
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		path: raw.path,
		label: raw.label ?? '',
		icon: raw.icon ?? '',
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
}

export async function listFolders(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<FolderItem[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawFolderRecord[]]>(
		db,
		'SELECT * FROM folder WHERE workspace_id = $ws ORDER BY path ASC;',
		{ ws: workspaceId }
	);
	return (rows ?? []).map(mapRawToFolder);
}

export async function findFolderByPath(
	folderPath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<FolderItem | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawFolderRecord[]]>(
		db,
		'SELECT * FROM folder WHERE workspace_id = $ws AND path = $path LIMIT 1;',
		{ ws: workspaceId, path: folderPath }
	);
	const first = rows?.[0];
	return first ? mapRawToFolder(first) : null;
}

export async function insertFolder(input: {
	workspaceId: string;
	path: string;
	label: string;
	icon: string;
	now: string;
}): Promise<FolderItem> {
	const db = await getDb();
	const [rows] = await runQuery<[RawFolderRecord[]]>(
		db,
		`CREATE folder SET
			workspace_id = $workspaceId,
			path = $path,
			label = $label,
			icon = $icon,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create folder');
	return mapRawToFolder(created);
}

export async function updateFolderRecord(input: {
	id: string;
	path: string;
	label: string;
	now: string;
}): Promise<FolderItem> {
	const db = await getDb();
	const [rows] = await runQuery<[RawFolderRecord[]]>(
		db,
		`UPDATE $id SET path = $path, label = $label, updated_at = $now RETURN AFTER;`,
		{ id: toRecordId(input.id), path: input.path, label: input.label, now: input.now }
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Folder not found');
	return mapRawToFolder(updated);
}

export async function deleteFolderById(folderId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: toRecordId(folderId) });
}

export async function deleteFoldersByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE folder WHERE workspace_id = $ws;', { ws: workspaceId });
}
