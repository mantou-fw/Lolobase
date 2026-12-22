import { readerAskRateLimiter } from '#lib/server/security/route-limits.js';
import { readLimitedJsonBody } from '#lib/server/security/request-body.js';
import { askReader, ReaderInputError } from '#lib/server/services/reader.service.js';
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

function safeClientKey(getClientAddress: (() => string) | undefined): string {
	try {
		return (typeof getClientAddress === 'function' ? getClientAddress() : '')?.trim() || 'shared';
	} catch {
		return 'shared';
	}
}

export const POST: RequestHandler = async ({ request, params, getClientAddress }) => {
	const workspaceSlug = params.workspace ?? '';
	const rate = readerAskRateLimiter.consume(
		`ask:${workspaceSlug}:${safeClientKey(getClientAddress as (() => string) | undefined)}`
	);
	if (!rate.allowed) {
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
			{ 'Retry-After': String(rate.retryAfterSeconds) }
		);
	}
	const parsed = await readLimitedJsonBody(request, MAX_ASK_BODY_BYTES);
	if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
	const body =
		parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)
			? (parsed.value as Record<string, unknown>)
			: null;
	if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

	try {
		const result = await askReader({ workspaceSlug, question: body.question });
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
