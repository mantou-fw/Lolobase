import { error, json } from '@sveltejs/kit';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { MAX_ASSET_BYTES } from '#lib/domain/asset/asset.schema.js';
import { AssetStorageError, uploadLocalAssetBytes } from '#lib/server/services/asset.service.js';
import type { RequestHandler } from './$types';

export const PUT: RequestHandler = async ({ params, request }) => {
	await assertPermission('assets:write');
	const declaredLength = Number.parseInt(request.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(declaredLength) && declaredLength > MAX_ASSET_BYTES) {
		error(413, 'File exceeds the 15 MB upload limit');
	}
	let bytes: Buffer;
	try {
		bytes = Buffer.from(await request.arrayBuffer());
	} catch {
		error(400, 'Unable to read upload body');
	}
	try {
		const workspace = await resolveActiveWorkspaceSlug();
		const result = await uploadLocalAssetBytes(params.id ?? '', bytes, workspace);
		return json(result, { status: 200, headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		if (err instanceof AssetStorageError) error(400, err.message);
		const message = err instanceof Error ? err.message : 'Upload failed';
		error(400, message);
	}
};
