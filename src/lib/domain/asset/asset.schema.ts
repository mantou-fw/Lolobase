import { z } from 'zod';

export const MAX_ASSET_BYTES = 15 * 1024 * 1024;

export const ALLOWED_ASSET_MIME_PREFIXES = [
	'image/',
	'application/pdf',
	'text/plain',
	'text/markdown',
	'application/json'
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

export function isAllowedAssetMime(mimeType: string): boolean {
	return ALLOWED_ASSET_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}
