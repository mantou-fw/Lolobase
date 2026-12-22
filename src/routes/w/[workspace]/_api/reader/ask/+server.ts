import {
	readerAskRateLimiter,
	readerPreRateLimiter
} from '#lib/server/security/route-limits.js';
import { hasJsonContentType, readLimitedJsonBody } from '#lib/server/security/request-body.js';
import {
	askReader,
	ReaderInputError,
	resolvePublicReaderWorkspace
} from '#lib/server/services/reader.service.js';
import type { RequestHandler } from './$types';

const MAX_ASK_BODY_BYTES = 16_384;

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

function rateLimitedResponse(retryAfterSeconds: number): Response {
	return jsonResponse(
		{
			status: 'rate_limited',
			answered: false,
			unanswered: true,
			answer: '',
			citations: [],
			handoffAvailable: true,
			message: 'Too many questions. Please try again shortly.'
		},
		429,
		{ 'Retry-After': String(retryAfterSeconds) }
	);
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
	if (!preRate.allowed) return rateLimitedResponse(preRate.retryAfterSeconds);

	const workspace = await resolvePublicReaderWorkspace(params.workspace ?? '');
	if (!workspace) return jsonResponse({ error: 'Not found' }, 404);
	if (!hasJsonContentType(request)) {
		return jsonResponse({ error: 'Unsupported Media Type' }, 415);
	}
	const rate = readerAskRateLimiter.consume(`ask:${workspace.slug}:${clientKey}`);
	if (!rate.allowed) return rateLimitedResponse(rate.retryAfterSeconds);
	const parsed = await readLimitedJsonBody(request, MAX_ASK_BODY_BYTES);
	if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
	const body =
		parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)
			? (parsed.value as Record<string, unknown>)
			: null;
	if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

	try {
		const result = await askReader({
			workspaceSlug: workspace.slug,
			question: body.question,
			resolvedWorkspace: workspace
		});
		if (!result) return jsonResponse({ error: 'Not found' }, 404);
		return jsonResponse(result, result.status === 'unavailable' ? 503 : 200);
	} catch (error) {
		if (error instanceof ReaderInputError) {
			return jsonResponse({ error: error.message }, 400);
		}
		console.error(
			'[reader-ask] request failed:',
			error instanceof Error ? error.message : 'unknown error'
		);
		return jsonResponse(
			{
				status: 'unavailable',
				answered: false,
				unanswered: true,
				answer: '',
				citations: [],
				handoffAvailable: true,
				message: 'Reader Assistant is temporarily unavailable. Please try again or hand this off to the team.'
			},
			503
		);
	}
};
