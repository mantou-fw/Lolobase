import {
	isSafeInlineAssetMime,
	normalizeAssetMime
} from '../../domain/asset/asset.schema.js';

function contentDisposition(fileName: string, inline: boolean): string {
	const safeAscii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
	const encoded = encodeURIComponent(fileName);
	return `${inline ? 'inline' : 'attachment'}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

export function buildAssetResponseMetadata(
	fileName: string,
	mimeType: string
): { contentType: string; headers: Record<string, string> } {
	const normalizedMime = normalizeAssetMime(mimeType);
	// SVG and other non-raster/non-PDF types are always forced to binary attachment.
	const canInline = isSafeInlineAssetMime(normalizedMime);
	return {
		contentType: canInline ? normalizedMime : 'application/octet-stream',
		headers: {
			'Content-Type': canInline ? normalizedMime : 'application/octet-stream',
			'Content-Disposition': contentDisposition(fileName, canInline),
			'Content-Security-Policy': "default-src 'none'; sandbox",
			'X-Content-Type-Options': 'nosniff',
			'Cache-Control': 'public, max-age=3600'
		}
	};
}
