import fs from 'node:fs/promises';
import {
	classifyAssetKind,
	isAllowedAssetMime,
	MAX_ASSET_BYTES
} from '../../domain/asset/asset.schema.js';
import type { AssetItem } from '../../domain/asset/asset.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getServerConfig } from '../config/env.js';
import {
	deleteAssetById,
	findAssetById,
	insertAsset,
	listAssets,
	toPublicAsset
} from '../repositories/asset.repo.js';
import {
	generateSafeStoredName,
	resolveSafeAssetPath,
	sanitizeOriginalFileName
} from '../security/path-guard.js';

export interface AssetBinaryResult {
	fileName: string;
	mimeType: string;
	bytes: Buffer;
}

export async function listAllAssets(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<AssetItem[]> {
	const rows = await listAssets(workspaceId);
	return rows.map(toPublicAsset);
}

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

	const mimeType = file.type || 'application/octet-stream';
	if (!isAllowedAssetMime(mimeType)) {
		throw new Error(`Unsupported file type: ${mimeType}`);
	}

	const { assetsDir } = getServerConfig();
	await fs.mkdir(assetsDir, { recursive: true });

	const cleanFileName = sanitizeOriginalFileName(file.name);
	const storedName = generateSafeStoredName(cleanFileName);
	const targetPath = resolveSafeAssetPath(assetsDir, storedName);
	const bytes = Buffer.from(await file.arrayBuffer());

	await fs.writeFile(targetPath, bytes);

	const created = await insertAsset({
		workspaceId,
		fileName: cleanFileName,
		storedName,
		mimeType,
		kind: classifyAssetKind(mimeType),
		sizeBytes: bytes.byteLength,
		createdAt: new Date().toISOString()
	});

	return toPublicAsset(created);
}

export async function readAssetBinary(
	assetId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<AssetBinaryResult | null> {
	const row = await findAssetById(assetId, workspaceId);
	if (!row) return null;

	const { assetsDir } = getServerConfig();
	const targetPath = resolveSafeAssetPath(assetsDir, row.storedName);
	try {
		const bytes = await fs.readFile(targetPath);
		return {
			fileName: row.fileName,
			mimeType: row.mimeType,
			bytes
		};
	} catch {
		return null;
	}
}

export async function removeAsset(
	assetId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	const row = await findAssetById(assetId, workspaceId);
	if (!row) throw new Error('Asset not found');
	if (row.workspaceId !== workspaceId) {
		throw new Error('Asset does not belong to the active workspace');
	}

	const { assetsDir } = getServerConfig();
	const targetPath = resolveSafeAssetPath(assetsDir, row.storedName);
	await fs.rm(targetPath, { force: true });
	await deleteAssetById(row.id, workspaceId);

	return { deletedId: row.id };
}
