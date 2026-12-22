import { error } from '@sveltejs/kit';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { buildAssetResponseMetadata } from '#lib/server/security/asset-response.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { readAssetBinary } from '#lib/server/services/asset.service.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	const asset = await readAssetBinary(params.id, workspace);
	if (!asset) {
		error(404, 'Asset not found');
	}

	const { headers } = buildAssetResponseMetadata(asset.fileName, asset.mimeType);
	return new Response(new Uint8Array(asset.bytes), { headers });
};
