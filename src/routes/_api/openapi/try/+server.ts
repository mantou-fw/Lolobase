import { json, type RequestHandler } from '@sveltejs/kit';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	getConfiguredOpenApiAllowedBaseUrls,
	tryOpenApiRequest
} from '#lib/server/services/openapi-try.service.js';
import { getPublicWorkspaceDocsManifest } from '#lib/server/services/docs-manifest.service.js';

const MAX_REQUEST_JSON_BYTES = 300 * 1024;

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const contentLength = Number.parseInt(request.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_JSON_BYTES) {
		return json({ error: 'Request payload too large' }, { status: 413 });
	}
	let rawBody = '';
	try {
		rawBody = await request.text();
	} catch {
		return json({ error: 'Invalid JSON body' }, { status: 400 });
	}
	if (Buffer.byteLength(rawBody, 'utf8') > MAX_REQUEST_JSON_BYTES) {
		return json({ error: 'Request payload too large' }, { status: 413 });
	}
	let payload: unknown;
	try {
		payload = JSON.parse(rawBody);
	} catch {
		return json({ error: 'Invalid JSON body' }, { status: 400 });
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return json({ error: 'Invalid JSON body' }, { status: 400 });
	}
	const body = payload as Record<string, unknown>;
	const workspaceSlug = normalizeSegment(String(body.workspace ?? body.slug ?? ''));
	if (!workspaceSlug) return json({ error: 'Workspace is required' }, { status: 400 });
	const manifest = await getPublicWorkspaceDocsManifest(workspaceSlug);
	if (!manifest) return json({ error: 'Not found' }, { status: 404 });
	if (manifest.openapi?.tryItOut !== true) {
		return json({ error: 'Try-it-out is disabled for this workspace' }, { status: 403 });
	}
	const allowed = getConfiguredOpenApiAllowedBaseUrls(manifest.openapi?.allowedBaseUrls ?? []);
	if (allowed.length === 0) {
		return json({ error: 'Try-it-out allowlist is not configured' }, { status: 403 });
	}
	const targetUrl = typeof body.targetUrl === 'string' ? body.targetUrl : '';
	if (!targetUrl) return json({ error: 'targetUrl is required' }, { status: 400 });
	let clientIp = 'unknown';
	try {
		clientIp = getClientAddress() || 'unknown';
	} catch {
		clientIp = 'unknown';
	}
	try {
		const result = await tryOpenApiRequest(
			{
				targetUrl,
				method: typeof body.method === 'string' ? body.method : 'GET',
				headers:
					body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)
						? (body.headers as Record<string, string>)
						: {},
				body: typeof body.body === 'string' ? body.body : ''
			},
			{ allowedBaseUrls: allowed, rateLimitKey: `${workspaceSlug}:${clientIp}` }
		);
		return json(result, {
			headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Try-it-out request failed';
		const limited = /rate limit|concurrency limit/i.test(message);
		return json(
			{ error: message },
			{
				status: limited ? 429 : 400,
				headers: {
					'Cache-Control': 'no-store',
					...(limited ? { 'Retry-After': '60' } : {})
				}
			}
		);
	}
};
