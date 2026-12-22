import type { AssetItem, AssetKind } from '../../domain/asset/asset.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/surreal/bootstrap.js';
import { runQuery } from '../db/surreal/client.js';
import { toIdString, toIsoString, toRecordId } from '../db/surreal/record-id.js';

export interface AssetRow extends AssetItem {
	workspaceId: string;
	storedName: string;
}

interface RawAssetRecord {
	id: unknown;
	workspace_id?: string;
	file_name: string;
	stored_name: string;
	mime_type: string;
	kind: string;
	size_bytes: number;
	created_at?: unknown;
}

export interface InsertAssetInput {
	workspaceId: string;
	fileName: string;
	storedName: string;
	mimeType: string;
	kind: AssetKind;
	sizeBytes: number;
	createdAt: string;
}

function toAssetKind(raw: string): AssetKind {
	if (raw === 'image' || raw === 'document') return raw;
	return 'other';
}

function mapRawToAssetRow(raw: RawAssetRecord): AssetRow {
	const id = toIdString(raw.id);
	return {
		id,
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		fileName: raw.file_name,
		storedName: raw.stored_name,
		mimeType: raw.mime_type,
		kind: toAssetKind(raw.kind),
		sizeBytes: Number(raw.size_bytes ?? 0),
		url: `/_api/assets/${encodeURIComponent(id)}`,
		createdAt: toIsoString(raw.created_at)
	};
}

export function toPublicAsset(row: AssetRow): AssetItem {
	return {
		id: row.id,
		fileName: row.fileName,
		mimeType: row.mimeType,
		kind: row.kind,
		sizeBytes: row.sizeBytes,
		url: row.url,
		createdAt: row.createdAt
	};
}

export async function listAssets(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<AssetRow[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawAssetRecord[]]>(
		db,
		'SELECT * FROM asset WHERE workspace_id = $ws ORDER BY created_at DESC;',
		{ ws: workspaceId }
	);
	return (rows ?? []).map(mapRawToAssetRow);
}

export async function countAssetsByWorkspace(): Promise<Map<string, number>> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ workspace_id?: string }>]>(
		db,
		'SELECT workspace_id FROM asset;'
	);
	const counts = new Map<string, number>();
	for (const row of rows ?? []) {
		const ws = row.workspace_id || DEFAULT_WORKSPACE_SLUG;
		counts.set(ws, (counts.get(ws) ?? 0) + 1);
	}
	return counts;
}

export async function findAssetById(assetId: string): Promise<AssetRow | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawAssetRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: toRecordId(assetId)
	});
	const first = rows?.[0];
	return first ? mapRawToAssetRow(first) : null;
}

export async function insertAsset(input: InsertAssetInput): Promise<AssetRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawAssetRecord[]]>(
		db,
		`CREATE asset SET
			workspace_id = $workspaceId,
			file_name = $fileName,
			stored_name = $storedName,
			mime_type = $mimeType,
			kind = $kind,
			size_bytes = $sizeBytes,
			created_at = $createdAt
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create asset record');
	return mapRawToAssetRow(created);
}

export async function deleteAssetById(assetId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: toRecordId(assetId) });
}

export async function deleteAssetsByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE asset WHERE workspace_id = $ws;', { ws: workspaceId });
}
