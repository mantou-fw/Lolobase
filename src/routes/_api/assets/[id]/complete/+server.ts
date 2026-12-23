import { error, json } from '@sveltejs/kit';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	abortAssetUpload,
	AssetStorageError,
	completeAssetUpload
} from '#lib/server/services/asset.service.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params }) => {
	await assertPermission('assets:write');
	try {
		const workspace = await resolveActiveWorkspaceSlug();
		const asset = await completeAssetUpload(params.id ?? '', workspace);
		return json(asset, { status: 200, headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		if (err instanceof AssetStorageError) error(400, err.message);
		const message = err instanceof Error ? err.message : 'Unable to complete upload';
		error(400, message);
	}
};

export const DELETE: RequestHandler = async ({ params }) => {
	await assertPermission('assets:write');
	try {
		const workspace = await resolveActiveWorkspaceSlug();
		const result = await abortAssetUpload(params.id ?? '', workspace);
		return json(result, { status: 200, headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		if (err instanceof AssetStorageError) error(400, err.message);
		const message = err instanceof Error ? err.message : 'Unable to abort upload';
		error(400, message);
	}
};
