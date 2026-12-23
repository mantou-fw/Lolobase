import { error, json } from '@sveltejs/kit';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { AssetStorageError, initiateAssetUpload } from '#lib/server/services/asset.service.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	await assertPermission('assets:write');
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		error(400, 'Invalid JSON body');
	}
	const payload = (body ?? {}) as Record<string, unknown>;
	const fileName = typeof payload.fileName === 'string' ? payload.fileName : '';
	const mimeType = typeof payload.mimeType === 'string' ? payload.mimeType : '';
	const sizeBytes = typeof payload.sizeBytes === 'number' ? payload.sizeBytes : Number.NaN;
	try {
		const workspace = await resolveActiveWorkspaceSlug();
		const initiated = await initiateAssetUpload({ fileName, mimeType, sizeBytes }, workspace);
		return json(initiated, { status: 201, headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		if (err instanceof AssetStorageError) error(400, err.message);
		const message = err instanceof Error ? err.message : 'Unable to initiate upload';
		error(400, message);
	}
};
