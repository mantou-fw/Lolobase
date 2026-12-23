import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { AssetItem, AssetKind } from '../../domain/asset/asset.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { isValidUuid } from '../db/record-id.js';
import {
	assets,
	workspaces,
	type AssetLifecycleStatus,
	type AssetRow as AssetTableRow,
	type AssetStorageDriver
} from '../db/schema.js';
import { findWorkspaceScope, openWorkspaceScope } from './workspace-scope.js';

export interface AssetRow extends AssetItem {
	workspaceId: string;
	organizationId: string;
	storedName: string;
	driver: AssetStorageDriver;
	objectKey: string;
	status: AssetLifecycleStatus;
	sha256: string | null;
	etag: string | null;
	readyAt: string | null;
}

export interface InsertAssetInput {
	/** Optional pre-generated asset UUID (used by two-phase uploads). */
	id?: string;
	workspaceId: string;
	fileName: string;
	storedName: string;
	mimeType: string;
	kind: AssetKind;
	sizeBytes: number;
	createdAt: string;
	uploadedBy?: string;
	driver?: AssetStorageDriver;
	objectKey?: string;
	status?: AssetLifecycleStatus;
	sha256?: string | null;
	etag?: string | null;
	readyAt?: string | null;
}

function toAssetKind(raw: string): AssetKind {
	if (raw === 'image' || raw === 'document') return raw;
	return 'other';
}

function mapRowToAssetRow(row: AssetTableRow, workspaceSlug: string): AssetRow {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		organizationId: row.organizationId ?? '',
		fileName: row.fileName,
		storedName: row.storedName,
		mimeType: row.mimeType,
		kind: toAssetKind(row.kind),
		sizeBytes: Number(row.sizeBytes ?? 0),
		url: `/_api/assets/${encodeURIComponent(row.id)}`,
		createdAt: row.createdAt.toISOString(),
		driver: row.driver === 's3' ? 's3' : 'local',
		objectKey: row.objectKey || row.storedName,
		status:
			row.status === 'pending' || row.status === 'deleting' || row.status === 'failed'
				? row.status
				: 'ready',
		sha256: row.sha256 ?? null,
		etag: row.etag ?? null,
		readyAt: row.readyAt ? row.readyAt.toISOString() : null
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
			...(input.id ? { id: input.id } : {}),
			workspaceId: wsUuid,
			organizationId: sql`NULL::uuid`,
			fileName: input.fileName,
			storedName: input.storedName,
			mimeType: input.mimeType,
			kind: toAssetKind(input.kind),
			sizeBytes: input.sizeBytes,
			uploadedBy: input.uploadedBy && isValidUuid(input.uploadedBy) ? input.uploadedBy : null,
			driver: input.driver ?? 'local',
			objectKey: input.objectKey ?? input.storedName,
			status: input.status ?? 'ready',
			sha256: input.sha256 ?? null,
			etag: input.etag ?? null,
			readyAt:
				input.readyAt === null
					? null
					: input.readyAt
						? new Date(input.readyAt)
						: input.status === 'pending'
							? null
							: new Date(input.createdAt),
			createdAt: new Date(input.createdAt)
		})
		.returning();
	if (!created) throw new Error('Failed to create asset record');
	return mapRowToAssetRow(created, input.workspaceId);
}

export interface InsertPendingAssetInput {
	id?: string;
	workspaceId: string;
	fileName: string;
	storedName: string;
	mimeType: string;
	kind: AssetKind;
	sizeBytes: number;
	uploadedBy?: string;
	driver: AssetStorageDriver;
}

/** Inserts a two-phase upload placeholder row (`status='pending'`, no object). */
export async function insertPendingAsset(input: InsertPendingAssetInput): Promise<AssetRow> {
	return insertAsset({
		workspaceId: input.workspaceId,
		fileName: input.fileName,
		storedName: input.storedName,
		mimeType: input.mimeType,
		kind: input.kind,
		sizeBytes: input.sizeBytes,
		createdAt: new Date().toISOString(),
		...(input.id ? { id: input.id } : {}),
		uploadedBy: input.uploadedBy,
		driver: input.driver,
		objectKey: '',
		status: 'pending',
		sha256: null,
		etag: null,
		readyAt: null
	});
}

export async function markAssetReady(
	assetId: string,
	workspaceId: string,
	input: {
		driver: AssetStorageDriver;
		objectKey: string;
		mimeType: string;
		sizeBytes: number;
		sha256: string;
		etag: string | null;
	}
): Promise<AssetRow | null> {
	if (!isValidUuid(assetId)) return null;
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const [updated] = await db
		.update(assets)
		.set({
			driver: input.driver,
			objectKey: input.objectKey,
			status: 'ready',
			mimeType: input.mimeType,
			sizeBytes: input.sizeBytes,
			sha256: input.sha256,
			etag: input.etag,
			readyAt: new Date()
		})
		.where(
			and(eq(assets.workspaceId, wsUuid), eq(assets.id, assetId), eq(assets.status, 'pending'))
		)
		.returning();
	return updated ? mapRowToAssetRow(updated, workspaceId) : null;
}

export async function updateAssetStatus(
	assetId: string,
	workspaceId: string,
	status: AssetLifecycleStatus
): Promise<AssetRow | null> {
	if (!isValidUuid(assetId)) return null;
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const [updated] = await db
		.update(assets)
		.set({ status })
		.where(and(eq(assets.workspaceId, wsUuid), eq(assets.id, assetId)))
		.returning();
	return updated ? mapRowToAssetRow(updated, workspaceId) : null;
}

/** List every asset row visible in the current tenant transaction (RLS scoped). */
export async function listAllAssetRecords(): Promise<AssetTableRow[]> {
	const db = await getDb();
	return db.select().from(assets).orderBy(desc(assets.createdAt));
}

export async function listAssetRecordsOlderThan(
	status: AssetLifecycleStatus,
	olderThan: Date
): Promise<AssetTableRow[]> {
	const db = await getDb();
	return db
		.select()
		.from(assets)
		.where(and(eq(assets.status, status), lt(assets.createdAt, olderThan)))
		.orderBy(desc(assets.createdAt));
}

export async function findAssetRecordById(assetId: string): Promise<AssetTableRow | null> {
	if (!isValidUuid(assetId)) return null;
	const db = await getDb();
	const [row] = await db.select().from(assets).where(eq(assets.id, assetId)).limit(1);
	return row ?? null;
}

export async function deleteAssetRecordById(assetId: string): Promise<boolean> {
	if (!isValidUuid(assetId)) return false;
	const db = await getDb();
	const deleted = await db
		.delete(assets)
		.where(eq(assets.id, assetId))
		.returning({ id: assets.id });
	return deleted.length > 0;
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
