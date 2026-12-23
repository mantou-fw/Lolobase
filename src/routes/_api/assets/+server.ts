import { error, json } from '@sveltejs/kit';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { MAX_ASSET_BYTES } from '#lib/domain/asset/asset.schema.js';
import { readLimitedBytes } from '#lib/server/security/request-body.js';
import { saveUploadedAsset } from '#lib/server/services/asset.service.js';
import type { RequestHandler } from './$types';

const MAX_MULTIPART_OVERHEAD_BYTES = 256 * 1024;

export const POST: RequestHandler = async ({ request }) => {
	await assertPermission('assets:write');

	const contentType = request.headers.get('content-type') ?? '';
	if (!contentType.toLowerCase().includes('multipart/form-data')) {
		error(400, 'Expected multipart/form-data upload');
	}
	const maxMultipartBytes = MAX_ASSET_BYTES + MAX_MULTIPART_OVERHEAD_BYTES;
	const declaredLength = Number.parseInt(request.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(declaredLength) && declaredLength > maxMultipartBytes) {
		error(413, 'File exceeds the 15 MB upload limit');
	}
	// Stream-cap the multipart body before parsing/buffering into memory so
	// chunked or lying Content-Length uploads cannot exceed the 15 MB cap.
	const rawBody = await readLimitedBytes(request, maxMultipartBytes);
	if (!rawBody.ok) {
		error(rawBody.status, rawBody.status === 413 ? 'File exceeds the 15 MB upload limit' : rawBody.error);
	}
	let formData: FormData;
	try {
		const bodyBytes = new Uint8Array(rawBody.bytes.byteLength);
		bodyBytes.set(rawBody.bytes);
		formData = await new Response(bodyBytes.buffer, {
			headers: { 'content-type': contentType }
		}).formData();
	} catch {
		error(400, 'Invalid multipart upload body');
	}
	const file = formData.get('file');
	if (!(file instanceof File)) {
		error(400, 'Missing file field in multipart upload');
	}
	if (file.size > MAX_ASSET_BYTES) {
		error(413, 'File exceeds the 15 MB upload limit');
	}

	try {
		const workspace = await resolveActiveWorkspaceSlug();
		const asset = await saveUploadedAsset(file, workspace);
		return json(asset, { status: 201, headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Upload failed';
		error(400, message);
	}
};
