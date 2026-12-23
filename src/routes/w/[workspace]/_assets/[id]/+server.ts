import { createHash } from 'node:crypto';
import { buildAssetResponseMetadata } from '#lib/server/security/asset-response.js';
import { etagMatches, buildNotModifiedHeaders } from '#lib/server/security/http-cache.js';
import { publicAssetRateLimiter } from '#lib/server/security/route-limits.js';
import { readPublicAssetBinary } from '#lib/server/services/public-asset.service.js';
import { resolvePublicDocsCacheControl } from '#lib/server/services/public-docs.service.js';
import type { RequestHandler } from './$types';

function notFoundResponse(): Response {
	return new Response(null, {
		status: 404,
		headers: {
			'Cache-Control': 'no-store',
			Vary: 'Cookie',
			'X-Content-Type-Options': 'nosniff'
		}
	});
}

export const GET: RequestHandler = async ({
	params,
	url,
	getClientAddress,
	locals,
	request
}) => {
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
	const isAuthenticated = Boolean((locals as { user?: unknown } | undefined)?.user);
	try {
		const asset = await readPublicAssetBinary(params.workspace, params.id, {
			requestOrigin: url?.origin,
			bypassCache: isAuthenticated
		});
		if (!asset) return notFoundResponse();
		const { headers } = buildAssetResponseMetadata(asset.fileName, asset.mimeType);
		if (isAuthenticated) {
			headers['Cache-Control'] = 'private, no-store';
			headers.Vary = 'Cookie';
		} else {
			const bytes = new Uint8Array(asset.bytes);
			const digest = createHash('sha256').update(bytes).digest('base64url').slice(0, 24);
			const etag = `"asset-${digest}"`;
			headers['Cache-Control'] = resolvePublicDocsCacheControl();
			headers.Vary = 'Cookie';
			headers.ETag = etag;
			if (etagMatches(request?.headers?.get('if-none-match'), etag)) {
				return new Response(null, {
					status: 304,
					headers: buildNotModifiedHeaders(new Headers(headers))
				});
			}
		}
		return new Response(new Uint8Array(asset.bytes), { headers });
	} catch {
		return notFoundResponse();
	}
};
