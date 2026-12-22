import { json, type RequestHandler } from '@sveltejs/kit';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import {
	consumeOpenApiTryCoarseSlot,
	getConfiguredOpenApiAllowedBaseUrls,
	tryOpenApiRequest
} from '#lib/server/services/openapi-try.service.js';
import { getPublicWorkspaceDocsManifest } from '#lib/server/services/docs-manifest.service.js';
import { getPublicPages } from '#lib/server/services/public-docs.service.js';

const MAX_REQUEST_JSON_BYTES = 300 * 1024;

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	let clientIp = '';
	try {
		clientIp = getClientAddress()?.trim() || '';
	} catch {
		clientIp = '';
	}
	// Never trust an unconfigured proxy's X-Forwarded-For header; fall back to
	// one fixed shared bucket when no trusted client address is available.
	clientIp = clientIp.slice(0, 100) || 'shared';
	try {
		consumeOpenApiTryCoarseSlot(`endpoint:${clientIp}`);
	} catch {
		return json(
			{ error: 'Try-it-out rate limit exceeded' },
			{
				status: 429,
				headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' }
			}
		);
	}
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
	// Uniform 404 for nonexistent, invalid-manifest, or zero-exposed-page workspaces.
	const exposedPages = await getPublicPages(workspaceSlug);
	if (exposedPages.length === 0) return json({ error: 'Not found' }, { status: 404 });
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
