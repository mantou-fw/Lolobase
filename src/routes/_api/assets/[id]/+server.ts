import { error } from '@sveltejs/kit';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { buildAssetResponseMetadata } from '#lib/server/security/asset-response.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { getAssetDownload, removeAsset } from '#lib/server/services/asset.service.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	const download = await getAssetDownload(params.id, workspace, actor.rbacRole);
	if (!download) {
		error(404, 'Asset not found');
	}
	if (download.kind === 'redirect') {
		return new Response(null, {
			status: 302,
			headers: {
				Location: download.url,
				'Content-Type': 'application/octet-stream',
				'Content-Disposition': 'attachment',
				'Content-Security-Policy': "default-src 'none'; sandbox",
				'Cache-Control': 'private, no-store',
				'Referrer-Policy': 'no-referrer',
				'X-Content-Type-Options': 'nosniff'
			}
		});
	}
	const { headers } = buildAssetResponseMetadata(
		download.asset.fileName,
		download.asset.mimeType
	);
	headers['Cache-Control'] = 'private, no-store';
	return new Response(new Uint8Array(download.asset.bytes), { headers });
};

export const DELETE: RequestHandler = async ({ params }) => {
	await assertPermission('assets:write');
	const workspace = await resolveActiveWorkspaceSlug();
	try {
		const result = await removeAsset(params.id, workspace);
		return new Response(JSON.stringify(result), {
			status: 200,
			headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Asset not found';
		error(404, message);
	}
};
