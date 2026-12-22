import { buildAssetResponseMetadata } from '#lib/server/security/asset-response.js';
import { publicAssetRateLimiter } from '#lib/server/security/route-limits.js';
import { readPublicAssetBinary } from '#lib/server/services/public-asset.service.js';
import type { RequestHandler } from './$types';

function notFoundResponse(): Response {
	return new Response(null, {
		status: 404,
		headers: {
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff'
		}
	});
}

export const GET: RequestHandler = async ({ params, url, getClientAddress }) => {
	let clientKey = '';
	try {
		clientKey = typeof getClientAddress === 'function' ? getClientAddress()?.trim() || '' : '';
	} catch {
		clientKey = '';
	}
	const rate = publicAssetRateLimiter.consume(clientKey || 'shared');
	if (!rate.allowed) {
		return new Response('Too many asset requests', {
			status: 429,
			headers: {
				'Content-Type': 'text/plain; charset=utf-8',
				'Cache-Control': 'no-store',
				'Content-Security-Policy': "default-src 'none'; sandbox",
				'X-Content-Type-Options': 'nosniff',
				'Retry-After': String(rate.retryAfterSeconds)
			}
		});
	}
	try {
		const asset = await readPublicAssetBinary(params.workspace, params.id, {
			requestOrigin: url?.origin
		});
		if (!asset) return notFoundResponse();
		const { headers } = buildAssetResponseMetadata(asset.fileName, asset.mimeType);
		return new Response(new Uint8Array(asset.bytes), { headers });
	} catch {
		return notFoundResponse();
	}
};
