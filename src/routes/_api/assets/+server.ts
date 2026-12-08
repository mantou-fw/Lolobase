import { error, json } from '@sveltejs/kit';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { saveUploadedAsset } from '#lib/server/services/asset.service.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	await assertPermission('assets:write');

	const formData = await request.formData();
	const file = formData.get('file');
	if (!(file instanceof File)) {
		error(400, 'Missing file field in multipart upload');
	}

	try {
		const workspace = await resolveActiveWorkspaceSlug();
		const asset = await saveUploadedAsset(file, workspace);
		return json(asset, { status: 201 });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Upload failed';
		error(400, message);
	}
};
