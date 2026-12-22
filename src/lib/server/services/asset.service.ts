import fs from 'node:fs/promises';
import {
	classifyAssetKind,
	isAllowedAssetMime,
	isSvgAsset,
	MAX_ASSET_BYTES,
	normalizeAssetMime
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

function hasBinarySignature(bytes: Buffer, signature: number[], offset = 0): boolean {
	if (bytes.length < offset + signature.length) return false;
	return signature.every((value, index) => bytes[offset + index] === value);
}

/** Detect common binary formats by magic bytes (never trusts the client MIME). */
export function sniffAssetMime(bytes: Buffer): string | null {
	if (hasBinarySignature(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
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

	const bytes = Buffer.from(await file.arrayBuffer());
	const cleanFileName = sanitizeOriginalFileName(file.name);
	const mimeType = resolveUploadMime(file.type || '', cleanFileName, bytes);

	const { assetsDir } = getServerConfig();
	await fs.mkdir(assetsDir, { recursive: true });
	const storedName = generateSafeStoredName(cleanFileName);
	const targetPath = resolveSafeAssetPath(assetsDir, storedName);

	await fs.writeFile(targetPath, bytes);

	let created;
	try {
		created = await insertAsset({
			workspaceId,
			fileName: cleanFileName,
			storedName,
			mimeType,
			kind: classifyAssetKind(mimeType),
			sizeBytes: bytes.byteLength,
			createdAt: new Date().toISOString()
		});
	} catch (error) {
		// Never leave an orphan file on disk if the database insert fails.
		await fs.rm(targetPath, { force: true }).catch(() => undefined);
		throw error;
	}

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
	// Remove the DB row first: if deletion fails the file remains recoverable;
	// once committed, best-effort delete the stored blob.
	await deleteAssetById(row.id, workspaceId);
	await fs.rm(targetPath, { force: true });

	return { deletedId: row.id };
}
