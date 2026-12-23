import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import {
	classifyAssetKind,
	isAllowedAssetMime,
	isInlineImageAssetMime,
	isSvgAsset,
	MAX_ASSET_BYTES,
	normalizeAssetMime
} from '../../domain/asset/asset.schema.js';
import type { AssetItem } from '../../domain/asset/asset.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { withTx, type Database, type DbTransaction } from '../db/client.js';
import type { AssetLifecycleStatus, AssetStorageDriver } from '../db/schema.js';
import { assets, workspaces } from '../db/schema.js';
import { isValidUuid } from '../db/record-id.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { enqueueJob } from '../jobs/queue.js';
import {
	deleteAssetById,
	deleteAssetRecordById,
	findAssetById,
	findAssetRecordById,
	insertAsset,
	insertPendingAsset,
	listAllAssetRecords,
	listAssetRecordsOlderThan,
	listAssets,
	markAssetReady,
	toPublicAsset,
	updateAssetStatus,
	type AssetRow
} from '../repositories/asset.repo.js';
import { sanitizeOriginalFileName } from '../security/path-guard.js';
import {
	createLocalObjectStore,
	createS3ObjectStore,
	formalAssetKey,
	getObjectStore,
	getStorageConfig,
	isS3StorageEnabled,
	temporaryAssetKey,
	type ObjectStore
} from '../storage/object-store.js';
import { authenticatedReader, canRead } from '../../domain/page/page-access.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { findAllPages } from '../repositories/page.repo.js';

function hasBinarySignature(bytes: Buffer, signature: number[], offset = 0): boolean {
	if (bytes.length < offset + signature.length) return false;
	return signature.every((value, index) => bytes[offset + index] === value);
}

/** Detect common binary formats by magic bytes (never trusts the client MIME). */
export function sniffAssetMime(bytes: Buffer): string | null {
	// Require more than the bare 8-byte signature so truncated magic-only stubs
	// cannot be accepted as a ready PNG asset.
	if (
		bytes.length >= 12 &&
		hasBinarySignature(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
	) {
		return 'image/png';
	}
	if (hasBinarySignature(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
	if (hasBinarySignature(bytes, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
	if (
		hasBinarySignature(bytes, [0x52, 0x49, 0x46, 0x46]) &&
		hasBinarySignature(bytes, [0x57, 0x45, 0x42, 0x50], 8)
	) {
		return 'image/webp';
	}
	if (hasBinarySignature(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
	return null;
}

function looksLikeSvg(bytes: Buffer, declaredMime: string, fileName: string): boolean {
	if (isSvgAsset(declaredMime, fileName)) return true;
	const head = bytes.subarray(0, 4096).toString('utf8').trimStart().toLowerCase();
	return (
		head.includes('<svg') ||
		(head.startsWith('<?xml') && head.includes('svg')) ||
		head.includes('<!doctype svg')
	);
}

function isValidUtf8Text(bytes: Buffer): boolean {
	if (bytes.includes(0)) return false;
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		return true;
	} catch {
		return false;
	}
}

export function resolveUploadMime(
	declaredRaw: string,
	fileName: string,
	bytes: Buffer
): string {
	const declared = normalizeAssetMime(declaredRaw);
	if (looksLikeSvg(bytes, declared, fileName)) {
		throw new Error('SVG uploads are not allowed for security reasons');
	}

	const sniffed = sniffAssetMime(bytes);
	const lowerName = fileName.toLowerCase();
	const textExtension =
		lowerName.endsWith('.txt')
			? 'text/plain'
			: lowerName.endsWith('.md')
				? 'text/markdown'
				: lowerName.endsWith('.json')
					? 'application/json'
					: null;

	const isTextMime = (mime: string): boolean =>
		mime === 'text/plain' || mime === 'text/markdown' || mime === 'application/json';

	if (sniffed) {
		if (!isAllowedAssetMime(sniffed)) {
			throw new Error(`Unsupported file type: ${sniffed}`);
		}
		if (declared && declared !== 'application/octet-stream' && isTextMime(declared)) {
			throw new Error('File content does not match the declared file type');
		}
		if (
			declared &&
			declared !== 'application/octet-stream' &&
			(declared.startsWith('image/') || declared === 'application/pdf') &&
			declared !== sniffed
		) {
			throw new Error('File content does not match the declared file type');
		}
		return sniffed;
	}

	if (declared && isAllowedAssetMime(declared)) {
		if (isTextMime(declared)) {
			if (!isValidUtf8Text(bytes)) {
				throw new Error(`Invalid ${declared} file content`);
			}
			return declared;
		}
		// image/* or PDF without a valid signature is rejected.
		throw new Error('File content does not match the declared file type');
	}

	if (textExtension && isValidUtf8Text(bytes)) {
		return textExtension;
	}

	if (declaredRaw && !declared) throw new Error('Unsupported file type');
	throw new Error(`Unsupported file type: ${declared || 'unknown'}`);
}

export interface AssetBinaryResult {
	fileName: string;
	mimeType: string;
	bytes: Buffer;
}

export class AssetStorageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AssetStorageError';
	}
}

type AssetExecutor = Database | DbTransaction;

async function withTenantAssetContext<T>(fn: (executor: AssetExecutor) => Promise<T>): Promise<T> {
	const tenant = await import('../db/tenant-context.js').then((m) => m.getTenantContext());
	if (tenant?.orgId) {
		return withTx(async (tx) => fn(tx));
	}
	return fn(await getDb());
}

async function resolveWorkspaceIdentity(
	executor: AssetExecutor,
	workspaceSlug: string
): Promise<{ workspaceId: string; organizationId: string }> {
	const [workspace] = await executor
		.select({ id: workspaces.id, organizationId: workspaces.organizationId })
		.from(workspaces)
		.where(eq(workspaces.slug, workspaceSlug))
		.limit(1);
	if (!workspace) throw new AssetStorageError(`Workspace "${workspaceSlug}" not found`);
	return { workspaceId: workspace.id, organizationId: workspace.organizationId };
}

function sha256Hex(bytes: Buffer): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function storeForDriver(driver: AssetStorageDriver): ObjectStore {
	const configured = getObjectStore();
	if (configured.driver === driver) return configured;
	const config = getStorageConfig();
	if (driver === 's3') return createS3ObjectStore(config);
	return createLocalObjectStore(config.localDir);
}

function isNotFoundError(error: unknown): boolean {
	const candidate = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
	return (
		candidate?.name === 'NoSuchKey' ||
		candidate?.name === 'NotFound' ||
		candidate?.Code === 'NoSuchKey' ||
		candidate?.$metadata?.httpStatusCode === 404
	);
}

export async function listAllAssets(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<AssetItem[]> {
	const rows = await listAssets(workspaceId);
	return rows.map(toPublicAsset);
}

/** Legacy single-request upload (kept for existing multipart clients) using formal object keys. */
export async function saveUploadedAsset(
	file: File,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<AssetItem> {
	if (file.size <= 0) {
		throw new Error('Uploaded file is empty');
	}
	if (file.size > MAX_ASSET_BYTES) {
		throw new Error('File exceeds the 15 MB upload limit');
	}

	const bytes = Buffer.from(await file.arrayBuffer());
	const cleanFileName = sanitizeOriginalFileName(file.name);
	const mimeType = resolveUploadMime(file.type || '', cleanFileName, bytes);
	const assetId = randomUUID();
	const identity = await withTenantAssetContext((executor) =>
		resolveWorkspaceIdentity(executor, workspaceId)
	);
	const formalKey = formalAssetKey({
		orgId: identity.organizationId,
		workspaceId: identity.workspaceId,
		assetId
	});
	const store = getObjectStore();
	const putResult = await store.put(formalKey, bytes, { contentType: mimeType });
	const sha256 = sha256Hex(bytes);

	let created;
	try {
		created = await insertAsset({
			id: assetId,
			workspaceId,
			fileName: cleanFileName,
			storedName: assetId,
			mimeType,
			kind: classifyAssetKind(mimeType),
			sizeBytes: bytes.byteLength,
			createdAt: new Date().toISOString(),
			driver: store.driver,
			objectKey: formalKey,
			status: 'ready',
			sha256,
			etag: putResult.etag ?? null,
			readyAt: new Date().toISOString()
		});
	} catch (error) {
		await store.delete(formalKey).catch(() => undefined);
		throw error;
	}

	return toPublicAsset(created);
}

export interface InitiateAssetUploadInput {
	fileName: string;
	mimeType: string;
	sizeBytes: number;
}

export interface InitiatedAssetUpload {
	assetId: string;
	driver: AssetStorageDriver;
	objectKey: string;
	formalKey: string;
	uploadUrl: string | null;
	uploadMethod: 'PUT';
	headers: Record<string, string>;
	expiresInSeconds: number;
	expiresAt: string;
}

/**
 * Two-phase upload step 1/2: validate metadata + size, insert a pending row,
 * and return a presigned PUT to `tmp/{orgId}/{wsId}/{assetId}` (or a local
 * server upload URL when the local driver is active). Formal keys are never
 * presigned for PUT.
 */
export async function initiateAssetUpload(
	input: InitiateAssetUploadInput,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<InitiatedAssetUpload> {
	const fileName = sanitizeOriginalFileName(input.fileName || '');
	if (!fileName) throw new AssetStorageError('File name is required');
	if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
		throw new AssetStorageError('Uploaded file is empty');
	}
	if (input.sizeBytes > MAX_ASSET_BYTES) {
		throw new AssetStorageError('File exceeds the 15 MB upload limit');
	}
	const declaredMime = normalizeAssetMime(input.mimeType || 'application/octet-stream');
	if (isSvgAsset(declaredMime, fileName)) {
		throw new AssetStorageError('SVG uploads are not allowed for security reasons');
	}
	const identity = await withTenantAssetContext((executor) =>
		resolveWorkspaceIdentity(executor, workspaceSlug)
	);
	const assetId = randomUUID();
	const key = temporaryAssetKey({
		orgId: identity.organizationId,
		workspaceId: identity.workspaceId,
		assetId
	});
	const finalKey = formalAssetKey({
		orgId: identity.organizationId,
		workspaceId: identity.workspaceId,
		assetId
	});
	const store = getObjectStore();
	await withTenantAssetContext((executor) =>
		insertPendingAssetWithExecutor(executor, {
			id: assetId,
			workspaceId: workspaceSlug,
			fileName,
			storedName: assetId,
			mimeType: declaredMime || 'application/octet-stream',
			kind: classifyAssetKind(declaredMime),
			sizeBytes: Math.floor(input.sizeBytes),
			driver: store.driver
		})
	);
	const config = getStorageConfig();
	const presigned = await store.presignPut(key, {
		contentType: declaredMime || 'application/octet-stream',
		contentLength: Math.floor(input.sizeBytes),
		expiresInSeconds: config.presignPutTtlSeconds
	});
	const uploadUrl = presigned ?? `/_api/assets/${assetId}/upload`;
	return {
		assetId,
		driver: store.driver,
		objectKey: key,
		formalKey: finalKey,
		uploadUrl,
		uploadMethod: 'PUT',
		headers: { 'content-type': declaredMime || 'application/octet-stream' },
		expiresInSeconds: config.presignPutTtlSeconds,
		expiresAt: new Date(Date.now() + config.presignPutTtlSeconds * 1000).toISOString()
	};
}

async function insertPendingAssetWithExecutor(
	executor: AssetExecutor,
	input: Parameters<typeof insertPendingAsset>[0]
): Promise<AssetRow> {
	void executor;
	return insertPendingAsset(input);
}

/** Local-driver server fallback for the upload phase (`PUT /_api/assets/:id/upload`). */
export async function uploadLocalAssetBytes(
	assetId: string,
	bytes: Buffer,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ assetId: string; sizeBytes: number }> {
	if (!isValidUuid(assetId)) throw new AssetStorageError('Asset not found');
	const row = await findAssetById(assetId, workspaceSlug);
	if (!row) throw new AssetStorageError('Asset not found');
	if (row.status !== 'pending') throw new AssetStorageError('Upload is not pending');
	if (bytes.byteLength <= 0 || bytes.byteLength > MAX_ASSET_BYTES) {
		throw new AssetStorageError('Uploaded file is empty or exceeds the 15 MB upload limit');
	}
	if (bytes.byteLength !== row.sizeBytes) {
		throw new AssetStorageError('Upload size does not match the declared size');
	}
	const identity = await withTenantAssetContext((executor) =>
		resolveWorkspaceIdentity(executor, workspaceSlug)
	);
	const tmpKey = temporaryAssetKey({
		orgId: row.organizationId || identity.organizationId,
		workspaceId: identity.workspaceId,
		assetId
	});
	const store = getObjectStore();
	if (store.driver === 's3') {
		throw new AssetStorageError('Direct server upload is only available for local storage');
	}
	await store.put(tmpKey, bytes, { contentType: row.mimeType });
	return { assetId, sizeBytes: bytes.byteLength };
}

/**
 * Two-phase upload step 2/2 (idempotent): inspect the temporary object,
 * enforce sniffed MIME/SVG/size/sha256 checks, copy to the formal key, mark the
 * row ready, and remove the temp object.
 */
export async function completeAssetUpload(
	assetId: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<AssetItem> {
	if (!isValidUuid(assetId)) throw new AssetStorageError('Asset not found');
	const initial = await findAssetById(assetId, workspaceSlug);
	if (!initial) throw new AssetStorageError('Asset not found');
	if (initial.status === 'ready') return toPublicAsset(initial);
	if (initial.status !== 'pending') {
		throw new AssetStorageError(`Upload cannot be completed from status "${initial.status}"`);
	}

	// Serialize the whole complete sequence per asset with a transaction-scoped
	// PostgreSQL advisory lock. The lock lives in the database, so it also
	// covers concurrent requests handled by other app instances/processes; the
	// re-read below makes every waiter after the first observe `ready` and
	// return the same row instead of racing on (and deleting) the temporary
	// object. The formal object is still written before the DB row turns ready.
	const completed = await withTx(async (tx) => {
		await tx.execute(
			sql`SELECT pg_advisory_xact_lock(hashtextextended('asset.complete:' || ${assetId}::text, 0))`
		);
		const row = await findAssetById(assetId, workspaceSlug);
		if (!row) throw new AssetStorageError('Asset not found');
		if (row.status === 'ready') {
			return { asset: toPublicAsset(row), store: null, tmpKey: null };
		}
		if (row.status !== 'pending') {
			throw new AssetStorageError(`Upload cannot be completed from status "${row.status}"`);
		}
		const identity = await resolveWorkspaceIdentity(tx, workspaceSlug);
		const orgId = row.organizationId || identity.organizationId;
		const tmpKey = temporaryAssetKey({ orgId, workspaceId: identity.workspaceId, assetId });
		const finalKey = formalAssetKey({ orgId, workspaceId: identity.workspaceId, assetId });
		const store = storeForDriver(row.driver);
		const head = await store.head(tmpKey);
		if (!head) throw new AssetStorageError('Uploaded object was not found');
		if (head.size <= 0 || head.size > MAX_ASSET_BYTES) {
			throw new AssetStorageError('Uploaded object size is invalid');
		}
		const bytes = await store.get(tmpKey);
		if (!bytes || bytes.byteLength <= 0) {
			throw new AssetStorageError('Uploaded object is empty');
		}
		if (bytes.byteLength > MAX_ASSET_BYTES) {
			throw new AssetStorageError('File exceeds the 15 MB upload limit');
		}
		const declaredForSniff = row.mimeType === 'application/octet-stream' ? '' : row.mimeType;
		const mimeType = resolveUploadMime(declaredForSniff, row.fileName, bytes);
		const sha256 = sha256Hex(bytes);
		await store.copy(tmpKey, finalKey, { contentType: mimeType });
		const finalHead = await store.head(finalKey);
		if (!finalHead || finalHead.size !== bytes.byteLength) {
			throw new AssetStorageError('Stored object verification failed');
		}
		const updated = await markAssetReady(assetId, workspaceSlug, {
			driver: store.driver,
			objectKey: finalKey,
			mimeType,
			sizeBytes: bytes.byteLength,
			sha256,
			etag: finalHead.etag ?? null
		});
		if (!updated) {
			const latest = await findAssetById(assetId, workspaceSlug);
			if (latest?.status === 'ready') {
				return { asset: toPublicAsset(latest), store: null, tmpKey: null };
			}
			throw new AssetStorageError('Asset not found');
		}
		return { asset: toPublicAsset(updated), store, tmpKey };
	});
	if (completed.store && completed.tmpKey) {
		try {
			await completed.store.delete(completed.tmpKey);
		} catch {
			// Reconcile will purge leftover tmp objects.
		}
	}
	return completed.asset;
}

export async function abortAssetUpload(
	assetId: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ assetId: string; aborted: true }> {
	if (!isValidUuid(assetId)) throw new AssetStorageError('Asset not found');
	const row = await findAssetById(assetId, workspaceSlug);
	if (!row) throw new AssetStorageError('Asset not found');
	if (row.status === 'ready') throw new AssetStorageError('Completed uploads cannot be aborted');
	const identity = await withTenantAssetContext((executor) =>
		resolveWorkspaceIdentity(executor, workspaceSlug)
	);
	const tmpKey = temporaryAssetKey({
		orgId: row.organizationId || identity.organizationId,
		workspaceId: identity.workspaceId,
		assetId
	});
	const store = storeForDriver(row.driver);
	await store.delete(tmpKey).catch(() => undefined);
	await updateAssetStatus(assetId, workspaceSlug, 'failed');
	return { assetId, aborted: true };
}

export async function readAssetBinary(
	assetId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<AssetBinaryResult | null> {
	const row = await findAssetById(assetId, workspaceId);
	if (!row) return null;
	if (row.status !== 'ready') return null;
	const store = storeForDriver(row.driver);
	const key = row.objectKey || row.storedName;
	try {
		const bytes = await store.get(key);
		if (!bytes) return null;
		return {
			fileName: row.fileName,
			mimeType: row.mimeType,
			bytes
		};
	} catch {
		return null;
	}
}

/**
 * Prepares an authenticated private asset download: S3-backed assets return a
 * 60-second presigned GET redirect target; local assets stream directly.
 */
export async function getAssetDownload(
	assetId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null
): Promise<
	| {
			kind: 'redirect';
			url: string;
			expiresInSeconds: number;
			/** Safe response metadata the app-level 302 must also enforce. */
			headers: Record<string, string>;
		}
	| { kind: 'binary'; asset: AssetBinaryResult }
	| null
> {
	const row = await findAssetById(assetId, workspaceId);
	if (!row || row.status !== 'ready') return null;
	if (role !== undefined) {
		// Private download must honor canRead on referencing pages: roles that
		// cannot read any page referencing this asset get a uniform 404. Assets
		// with no referencing pages (fresh uploads) remain accessible to the
		// authenticated workspace actor.
		const pages = await findAllPages(workspaceId);
		const needle = assetId.toLowerCase();
		const referencing = pages.filter((page) => {
			const inContent = page.content.toLowerCase().includes(needle);
			const frontmatterText = JSON.stringify(page.frontmatter ?? {}).toLowerCase();
			return inContent || frontmatterText.includes(needle);
		});
		if (referencing.length > 0) {
			const allowed = referencing.some((page) =>
				role
					? canRead(
							authenticatedReader(role, {
								workspaceSlug: workspaceId,
								workspaceId: page.workspaceId,
								...(page.organizationId ? { organizationId: page.organizationId } : {})
							}),
							page
						)
					: false
			);
			if (!allowed) return null;
		}
	}
	const store = storeForDriver(row.driver);
	const key = row.objectKey || row.storedName;
	const expiresInSeconds = Math.min(
		Math.max(getStorageConfig().presignGetTtlSeconds, 1),
		3600
	);
	const meta = buildDownloadMetadata(row.fileName, row.mimeType);
	const presigned = await store.presignGet(key, {
		expiresInSeconds,
		contentType: meta.contentType,
		contentDisposition: meta.headers['Content-Disposition']
	});
	if (presigned) {
		return { kind: 'redirect', url: presigned, expiresInSeconds, headers: meta.headers };
	}
	const bytes = await store.get(key);
	if (!bytes) return null;
	return {
		kind: 'binary',
		asset: { fileName: row.fileName, mimeType: row.mimeType, bytes }
	};
}

function buildDownloadMetadata(
	fileName: string,
	mimeType: string
): { contentType: string; headers: Record<string, string> } {
	const normalized = normalizeAssetMime(mimeType);
	// D-20261223-09 item 13: only sniffed raster images may render inline on
	// the private download path; PDFs and every other type are attachments.
	const canInline = isInlineImageAssetMime(normalized);
	const safeAscii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
	const encoded = encodeURIComponent(fileName);
	return {
		contentType: canInline ? normalized : 'application/octet-stream',
		headers: {
			'Content-Type': canInline ? normalized : 'application/octet-stream',
			'Content-Disposition': `${canInline ? 'inline' : 'attachment'}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`,
			'Content-Security-Policy': "default-src 'none'; sandbox",
			'X-Content-Type-Options': 'nosniff',
			'Cache-Control': 'private, no-store'
		}
	};
}

/**
 * Deletes an asset via the async consistency path: mark `deleting`, enqueue an
 * `asset.delete` pg-boss job carrying orgId/workspaceId, and let the worker
 * remove the object before deleting the DB row.
 */
export async function removeAsset(
	assetId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	const row = await findAssetById(assetId, workspaceId);
	if (!row) throw new Error('Asset not found');
	if (row.workspaceId !== workspaceId) {
		throw new Error('Asset does not belong to the active workspace');
	}
	const identity = await withTenantAssetContext((executor) =>
		resolveWorkspaceIdentity(executor, workspaceId)
	);
	if (row.status !== 'deleting') {
		await updateAssetStatus(row.id, workspaceId, 'deleting');
	}
	try {
		await enqueueJob('asset.delete', {
			orgId: row.organizationId || identity.organizationId,
			workspaceId: identity.workspaceId,
			assetId: row.id,
			objectKey: row.objectKey,
			driver: row.driver
		});
	} catch (error) {
		// If the queue is unavailable, keep the invariant (object removed before row).
		const store = storeForDriver(row.driver);
		await store.delete(row.objectKey || row.storedName).catch(() => undefined);
		await deleteAssetById(row.id, workspaceId);
		console.error(
			JSON.stringify({
				component: 'assets',
				event: 'asset.delete_queue_failed',
				assetId: row.id,
				error: error instanceof Error ? error.message : String(error)
			})
		);
	}
	return { deletedId: row.id };
}

/** Worker implementation for `asset.delete` jobs (idempotent). */
export async function processAssetDeleteJob(payload: {
	orgId: string;
	workspaceId?: string;
	assetId: string;
	objectKey?: string;
	driver?: AssetStorageDriver;
}): Promise<void> {
	const assetId = typeof payload.assetId === 'string' ? payload.assetId : '';
	if (!isValidUuid(assetId)) throw new Error('Invalid assetId in asset.delete job');
	await runWithTenantContext(
		{ orgId: payload.orgId, ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}) },
		() =>
			withTx(async () => {
				const row = await findAssetRecordById(assetId);
				const driver = (row?.driver ?? payload.driver ?? 'local') as AssetStorageDriver;
				const key = row?.objectKey || payload.objectKey || '';
				if (key) {
					const store = storeForDriver(driver);
					try {
						await store.delete(key);
					} catch (error) {
						if (!isNotFoundError(error)) throw error;
					}
				}
				if (row) await deleteAssetRecordById(assetId);
			})
	);
}

export interface AssetReconcileReport {
	orgId: string;
	dryRun: boolean;
	pendingPurged: number;
	orphanObjectsDeleted: number;
	readyMissingObjects: string[];
	checkedAssets: number;
}

/**
 * Daily reconciliation: purge expired pending rows/tmp objects, delete orphan
 * objects under this organization's prefixes, and report ready rows whose
 * stored object is missing.
 */
export async function reconcileAssets(options: {
	orgId: string;
	dryRun?: boolean;
	now?: Date;
	pendingTtlMs?: number;
}): Promise<AssetReconcileReport> {
	const dryRun = Boolean(options.dryRun);
	const now = options.now ?? new Date();
	const pendingTtlMs = options.pendingTtlMs ?? 60 * 60 * 1000;
	const report: AssetReconcileReport = {
		orgId: options.orgId,
		dryRun,
		pendingPurged: 0,
		orphanObjectsDeleted: 0,
		readyMissingObjects: [],
		checkedAssets: 0
	};
	await runWithTenantContext({ orgId: options.orgId, source: 'default' }, () =>
		withTx(async () => {
			const cutoff = new Date(now.getTime() - pendingTtlMs);
			const allRows = await listAllAssetRecords();
			report.checkedAssets = allRows.length;
			const pendingExpired = await listAssetRecordsOlderThan('pending', cutoff);
			for (const row of pendingExpired) {
				const key = temporaryAssetKey({
					orgId: row.organizationId ?? options.orgId,
					workspaceId: row.workspaceId,
					assetId: row.id
				});
				if (!dryRun) {
					try {
						const store = storeForDriver(row.driver === 's3' ? 's3' : 'local');
						await store.delete(key).catch(() => undefined);
					} catch {
						// Driver not configured in this process; still purge expired pending row.
					}
					await deleteAssetRecordById(row.id);
				}
				report.pendingPurged += 1;
			}

			// Recover rows stuck in `deleting` (e.g. crash between status update
			// and job enqueue): remove object first, then the DB row.
			for (const row of allRows.filter((item) => item.status === 'deleting')) {
				const key = row.objectKey || row.storedName;
				if (dryRun) continue;
				try {
					if (key) {
						const store = storeForDriver(row.driver === 's3' ? 's3' : 'local');
						try {
							await store.delete(key);
						} catch (error) {
							if (!isNotFoundError(error)) throw error;
						}
					}
					await deleteAssetRecordById(row.id);
				} catch (error) {
					console.error(
						JSON.stringify({
							component: 'assets',
							event: 'asset.deleting_recovery_failed',
							orgId: options.orgId,
							assetId: row.id,
							error: error instanceof Error ? error.message : String(error)
						})
					);
				}
			}

			const liveRows = allRows.filter(
				(row) => row.status !== 'pending' && row.status !== 'deleting'
			);
			const knownFormalKeys = new Set<string>();
			for (const row of liveRows) {
				const key = row.objectKey || row.storedName;
				if (key) knownFormalKeys.add(key);
				if (row.status !== 'ready') continue;
				let head = null;
				try {
					const store = storeForDriver(row.driver === 's3' ? 's3' : 'local');
					head = await store.head(key).catch(() => null);
				} catch {
					head = null;
				}
				if (!head) {
					report.readyMissingObjects.push(row.id);
					console.error(
						JSON.stringify({
							component: 'assets',
							event: 'asset.ready_missing_object',
							orgId: options.orgId,
							assetId: row.id,
							objectKey: key
						})
					);
				}
			}

			const pendingKeys = new Set<string>(
				allRows
					.filter((row) => row.status === 'pending')
					.map((row) =>
						temporaryAssetKey({
							orgId: row.organizationId ?? options.orgId,
							workspaceId: row.workspaceId,
							assetId: row.id
						})
					)
			);
			const store = getObjectStore();
			if (store.listKeys) {
				for (const prefix of [`org/${options.orgId}/`, `tmp/${options.orgId}/`]) {
					const keys = await store.listKeys(prefix).catch(() => [] as string[]);
					for (const key of keys) {
						if (knownFormalKeys.has(key) || pendingKeys.has(key)) continue;
						if (!dryRun) {
							await store.delete(key).catch(() => undefined);
						}
						report.orphanObjectsDeleted += 1;
					}
				}
			}
		})
	);
	return report;
}

export function assetStorageInfo(): {
	driver: 'local' | 's3';
	s3Enabled: boolean;
	formalKeyExample: string;
} {
	const config = getStorageConfig();
	return {
		driver: config.driver,
		s3Enabled: isS3StorageEnabled(),
		formalKeyExample: 'org/{orgId}/ws/{wsId}/{assetId}'
	};
}
