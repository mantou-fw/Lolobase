import { json, type RequestHandler } from '@sveltejs/kit';
import { isValidPagePath, normalizePagePath, normalizeSegment } from '#lib/domain/page/page-path.js';
import { resolvePublicCopyMarkdownLimits } from '#lib/server/config/public-copy-markdown-config.js';
import { getCopyMarkdownRateLimiter, hashClientAddress } from '#lib/server/security/route-limits.js';
import { recordPublicCopyMarkdownEvent } from '#lib/server/services/analytics.service.js';
import { getPublicPageRecord } from '#lib/server/services/public-docs.service.js';

const BASE_HEADERS: Record<string, string> = {
	'Cache-Control': 'no-store',
	Vary: 'Cookie',
	'X-Content-Type-Options': 'nosniff'
};

function textResponse(message: string, status: number, extra: Record<string, string> = {}): Response {
	return new Response(message, {
		status,
		headers: {
			...BASE_HEADERS,
			'Content-Type': 'text/plain; charset=utf-8',
			...extra
		}
	});
}

/** Uniform 404 for missing, private, draft, excluded and cross-org pages. */
function notFoundResponse(): Response {
	return textResponse('Not found', 404);
}

function rateLimitedResponse(retryAfterSeconds: number): Response {
	return json(
		{ error: 'Too many requests' },
		{
			status: 429,
			headers: { ...BASE_HEADERS, 'Retry-After': String(Math.max(1, retryAfterSeconds)) }
		}
	);
}

/**
 * Anonymous bucket key: SHA-256 of the client address. The raw address never
 * leaves this function (no limiter state, log, event or response contains it).
 */
function hashedClientBucket(getClientAddress: (() => string) | undefined): string {
	let address = '';
	try {
		address = (typeof getClientAddress === 'function' ? getClientAddress() : '')?.trim() || '';
	} catch {
		address = '';
	}
	return `copy-markdown-ip:${hashClientAddress(address)}`;
}

type BodyReadResult =
	| { status: 'ok'; body: string }
	| { status: 'too_large' }
	| { status: 'error' };

async function readBodyWithLimit(request: Request, maxBytes: number): Promise<BodyReadResult> {
	const declared = Number(request.headers.get('content-length'));
	if (Number.isFinite(declared) && declared > maxBytes) return { status: 'too_large' };
	const reader = request.body?.getReader();
	if (!reader) return { status: 'ok', body: '' };
	const decoder = new TextDecoder();
	let total = 0;
	let body = '';
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined);
				return { status: 'too_large' };
			}
			body += decoder.decode(value, { stream: true });
		}
		body += decoder.decode();
		return { status: 'ok', body };
	} catch {
		return { status: 'error' };
	}
}

/** Accept the existing analytics `pagePath` convention plus a `path` alias. */
function extractPagePath(payload: unknown): string {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
	const record = payload as Record<string, unknown>;
	for (const key of ['pagePath', 'path']) {
		const value = record[key];
		if (typeof value === 'string' && value.trim()) return value;
	}
	return '';
}

/**
 * POST /w/{ws}/_api/copy-markdown (E4.3.3): rate-limited, body-capped tracking
 * for the contextual menu's "Copy page" action. Only public, published,
 * non-excluded pages are recorded; everything else is a uniform 404.
 */
export const POST: RequestHandler = async ({ params, request, getClientAddress }) => {
	const limits = resolvePublicCopyMarkdownLimits();
	const rate = getCopyMarkdownRateLimiter().consume(
		hashedClientBucket(getClientAddress as (() => string) | undefined)
	);
	if (!rate.allowed) return rateLimitedResponse(rate.retryAfterSeconds);

	const body = await readBodyWithLimit(request, limits.maxBodyBytes);
	if (body.status === 'too_large') return textResponse('Payload too large', 413);
	if (body.status === 'error') return textResponse('Invalid request', 400);

	let payload: unknown;
	try {
		payload = JSON.parse(body.body);
	} catch {
		return textResponse('Invalid request', 400);
	}
	const rawPagePath = extractPagePath(payload);
	if (!rawPagePath) return textResponse('Invalid request', 400);

	const workspaceSlug = normalizeSegment(params.workspace ?? '');
	const pagePath = normalizePagePath(rawPagePath);
	if (!workspaceSlug || !pagePath || !isValidPagePath(pagePath)) return notFoundResponse();

	const page = await getPublicPageRecord(pagePath, workspaceSlug);
	if (!page) return notFoundResponse();

	try {
		await recordPublicCopyMarkdownEvent({
			workspaceSlug,
			pageId: page.id,
			pagePath: page.path
		});
	} catch {
		// Never surface storage details to anonymous callers.
		console.warn('[public-docs] copy_markdown event write failed');
		return json({ error: 'Unable to record event' }, { status: 500, headers: BASE_HEADERS });
	}
	return json({ recorded: true }, { headers: BASE_HEADERS });
};
