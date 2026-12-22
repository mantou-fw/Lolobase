import { buildAssetResponseMetadata } from '#lib/server/security/asset-response.js';
import { readPublicAssetBinary } from '#lib/server/services/public-asset.service.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url }) => {
	const asset = await readPublicAssetBinary(params.workspace, params.id, {
		requestOrigin: url?.origin
	});
	if (!asset) {
		return new Response(null, {
			status: 404,
			headers: {
				'Cache-Control': 'no-store',
				'X-Content-Type-Options': 'nosniff'
			}
		});
	}
	const { headers } = buildAssetResponseMetadata(asset.fileName, asset.mimeType);
	return new Response(new Uint8Array(asset.bytes), { headers });
};
