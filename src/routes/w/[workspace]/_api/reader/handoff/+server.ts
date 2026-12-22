import {
	readerHandoffRateLimiter,
	readerPreRateLimiter
} from '#lib/server/security/route-limits.js';
import { hasJsonContentType, readLimitedJsonBody } from '#lib/server/security/request-body.js';
import {
	ReaderInputError,
	resolvePublicReaderWorkspace
} from '#lib/server/services/reader.service.js';
import { createReaderHandoff } from '#lib/server/services/reader-handoff.service.js';
import type { RequestHandler } from './$types';

const MAX_HANDOFF_BODY_BYTES = 8_192;

function jsonResponse(body: unknown, status: number, extraHeaders: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff',
			...extraHeaders
		}
	});
}

function safeClientKey(getClientAddress: (() => string) | undefined): string {
	try {
		return (typeof getClientAddress === 'function' ? getClientAddress() : '')?.trim() || 'shared';
	} catch {
		return 'shared';
	}
}

export const POST: RequestHandler = async ({ request, params, getClientAddress }) => {
	const clientKey = safeClientKey(getClientAddress as (() => string) | undefined);
	const preRate = readerPreRateLimiter.consume(`reader:${clientKey}`);
	if (!preRate.allowed) {
		return jsonResponse(
			{ error: 'Too many reader requests. Please try again shortly.' },
			429,
			{ 'Retry-After': String(preRate.retryAfterSeconds) }
		);
	}
	const workspace = await resolvePublicReaderWorkspace(params.workspace ?? '');
	if (!workspace) return jsonResponse({ error: 'Not found' }, 404);
	if (!hasJsonContentType(request)) {
		return jsonResponse({ error: 'Unsupported Media Type' }, 415);
	}
	const rate = readerHandoffRateLimiter.consume(`handoff:${workspace.slug}:${clientKey}`);
	if (!rate.allowed) {
		return jsonResponse(
			{ error: 'Too many handoff requests. Please try again shortly.' },
			429,
			{ 'Retry-After': String(rate.retryAfterSeconds) }
		);
	}
	const parsed = await readLimitedJsonBody(request, MAX_HANDOFF_BODY_BYTES);
	if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
	const body =
		parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)
			? (parsed.value as Record<string, unknown>)
			: null;
	if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

	try {
		const result = await createReaderHandoff({
			workspaceSlug: workspace.slug,
			question: body.question,
			pagePath: body.pagePath,
			pageUrl: body.pageUrl,
			contact: body.contact,
			resolvedWorkspace: workspace
		});
		if (!result) return jsonResponse({ error: 'Not found' }, 404);
		return jsonResponse(result, 201);
	} catch (error) {
		if (error instanceof ReaderInputError) {
			return jsonResponse({ error: error.message }, 400);
		}
		console.error(
			'[reader-handoff] request failed:',
			error instanceof Error ? error.message : 'unknown error'
		);
		return jsonResponse({ error: 'Unable to record handoff' }, 500);
	}
};
