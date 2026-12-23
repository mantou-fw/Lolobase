import { z } from 'zod';

export const MAX_ASSET_BYTES = 15 * 1024 * 1024;

export const ALLOWED_ASSET_MIME_TYPES = [
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'application/pdf',
	'text/plain',
	'text/markdown',
	'application/json'
] as const;

export const SAFE_INLINE_ASSET_MIME_TYPES = [
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'application/pdf'
] as const;

/**
 * D-20261223-09 item 13: on the private download path only sniffed raster
 * images may be served inline; every other MIME type is an attachment.
 */
export const INLINE_IMAGE_ASSET_MIME_TYPES = [
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp'
] as const;

export const deleteAssetSchema = z.object({
	id: z.string().trim().min(1, 'Asset ID is required')
});

export function classifyAssetKind(mimeType: string): 'image' | 'document' | 'other' {
	if (mimeType.startsWith('image/')) return 'image';
	if (
		mimeType === 'application/pdf' ||
		mimeType.startsWith('text/') ||
		mimeType === 'application/json'
	) {
		return 'document';
	}
	return 'other';
}

export function normalizeAssetMime(mimeType: string): string {
	return (mimeType || '').split(';')[0]!.trim().toLowerCase();
}

export function isSvgAsset(mimeType: string, fileName = ''): boolean {
	const normalized = normalizeAssetMime(mimeType);
	const lowerName = fileName.trim().toLowerCase();
	return (
		normalized === 'image/svg+xml' ||
		normalized.includes('svg') ||
		lowerName.endsWith('.svg') ||
		lowerName.endsWith('.svgz')
	);
}

export function isAllowedAssetMime(mimeType: string): boolean {
	const normalized = normalizeAssetMime(mimeType);
	if (!normalized || normalized.includes('svg')) return false;
	return (ALLOWED_ASSET_MIME_TYPES as readonly string[]).includes(normalized);
}

export function isSafeInlineAssetMime(mimeType: string): boolean {
	return (SAFE_INLINE_ASSET_MIME_TYPES as readonly string[]).includes(
		normalizeAssetMime(mimeType)
	);
}

export function isInlineImageAssetMime(mimeType: string): boolean {
	return (INLINE_IMAGE_ASSET_MIME_TYPES as readonly string[]).includes(
		normalizeAssetMime(mimeType)
	);
}
