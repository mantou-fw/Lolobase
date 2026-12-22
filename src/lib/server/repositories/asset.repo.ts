import { desc, eq, sql } from 'drizzle-orm';
import type { AssetItem, AssetKind } from '../../domain/asset/asset.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { isValidUuid } from '../db/record-id.js';
import { assets, workspaces, type AssetRow as AssetTableRow } from '../db/schema.js';
import { findWorkspaceScope, openWorkspaceScope } from './workspace-scope.js';

export interface AssetRow extends AssetItem {
	workspaceId: string;
	storedName: string;
}

export interface InsertAssetInput {
	workspaceId: string;
	fileName: string;
	storedName: string;
	mimeType: string;
	kind: AssetKind;
	sizeBytes: number;
	createdAt: string;
	uploadedBy?: string;
}

function toAssetKind(raw: string): AssetKind {
	if (raw === 'image' || raw === 'document') return raw;
	return 'other';
}

function mapRowToAssetRow(row: AssetTableRow, workspaceSlug: string): AssetRow {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		fileName: row.fileName,
		storedName: row.storedName,
		mimeType: row.mimeType,
		kind: toAssetKind(row.kind),
		sizeBytes: Number(row.sizeBytes ?? 0),
		url: `/_api/assets/${encodeURIComponent(row.id)}`,
		createdAt: row.createdAt.toISOString()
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
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(assets)
		.where(eq(assets.workspaceId, wsUuid))
		.orderBy(desc(assets.createdAt));
	return rows.map((row) => mapRowToAssetRow(row, workspaceId));
}

export async function countAssetsByWorkspace(): Promise<Map<string, number>> {
	const db = await getDb();
	const rows = await db
		.select({ slug: workspaces.slug, count: sql<number>`count(${assets.id})::int` })
		.from(assets)
		.innerJoin(workspaces, eq(assets.workspaceId, workspaces.id))
		.groupBy(workspaces.slug);
	const counts = new Map<string, number>();
	for (const row of rows) counts.set(row.slug, Number(row.count));
	return counts;
}

export async function findAssetById(
	assetId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<AssetRow | null> {
	if (!isValidUuid(assetId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(assets)
		.where(sql`${assets.workspaceId} = ${wsUuid} AND ${assets.id} = ${assetId}`)
		.limit(1);
	return row ? mapRowToAssetRow(row, workspaceId) : null;
}

export async function insertAsset(input: InsertAssetInput): Promise<AssetRow> {
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	const [created] = await db
		.insert(assets)
		.values({
			workspaceId: wsUuid,
			fileName: input.fileName,
			storedName: input.storedName,
			mimeType: input.mimeType,
			kind: toAssetKind(input.kind),
			sizeBytes: input.sizeBytes,
			uploadedBy: input.uploadedBy && isValidUuid(input.uploadedBy) ? input.uploadedBy : null,
			createdAt: new Date(input.createdAt)
		})
		.returning();
	if (!created) throw new Error('Failed to create asset record');
	return mapRowToAssetRow(created, input.workspaceId);
}

export async function deleteAssetById(
	assetId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(assetId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(assets)
		.where(sql`${assets.workspaceId} = ${wsUuid} AND ${assets.id} = ${assetId}`);
}

export async function deleteAssetsByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(assets).where(eq(assets.workspaceId, wsUuid));
}
