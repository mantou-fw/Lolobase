import { json } from '@sveltejs/kit';
import { getServerConfig } from '#lib/server/config/env.js';
import {
	MAX_WEBHOOK_BODY_BYTES,
	processGitHubEvent,
	verifyGitHubWebhookSignature
} from '#lib/server/services/github-sync.service.js';
import type { RequestHandler } from './$types';

const MAX_SUPPORTED_BODY_BYTES = MAX_WEBHOOK_BODY_BYTES;

function jsonResponse(body: unknown, status = 200): Response {
	return json(body, {
		status,
		headers: { 'Cache-Control': 'no-store' }
	});
}

async function readLimitedBody(request: Request): Promise<Uint8Array | null> {
	const contentLength = Number.parseInt(request.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(contentLength) && contentLength > MAX_SUPPORTED_BODY_BYTES) {
		return null;
	}
	if (!request.body) return new Uint8Array();
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		total += value.byteLength;
		if (total > MAX_SUPPORTED_BODY_BYTES) {
			await reader.cancel().catch(() => undefined);
			return null;
		}
		chunks.push(value);
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return combined;
}

export const POST: RequestHandler = async ({ request }) => {
	const secret = getServerConfig().githubWebhookSecret;
	if (!secret) {
		return jsonResponse({ error: 'GitHub webhook secret is not configured' }, 503);
	}
	let rawBody: Uint8Array | null;
	try {
		rawBody = await readLimitedBody(request);
	} catch {
		return jsonResponse({ error: 'Unable to read request body' }, 400);
	}
	if (!rawBody) {
		return jsonResponse({ error: 'Request payload too large' }, 413);
	}
	const signature = request.headers.get('x-hub-signature-256');
	if (!verifyGitHubWebhookSignature(rawBody, signature, secret)) {
		return jsonResponse({ error: 'Invalid signature' }, 401);
	}
	const event = (request.headers.get('x-github-event') ?? '').trim().toLowerCase();
	if (!event) {
		return jsonResponse({ event: '', status: 'ignored', reason: 'Missing event header' }, 202);
	}
	if (event !== 'ping' && event !== 'push' && event !== 'pull_request') {
		return jsonResponse(
			{ event, status: 'ignored', reason: 'Unsupported GitHub webhook event' },
			202
		);
	}
	let payload: unknown;
	try {
		payload = JSON.parse(new TextDecoder().decode(rawBody));
	} catch {
		return jsonResponse({ error: 'Invalid JSON payload' }, 400);
	}
	if (event === 'ping') {
		return jsonResponse({ event: 'ping', status: 'pong' }, 200);
	}
	try {
		const report = await processGitHubEvent(event, payload);
		const status = report.status === 'ignored' ? 202 : report.status === 'rejected' ? 400 : 200;
		return jsonResponse(report, status);
	} catch (error) {
		console.error(
			'[github-webhook] processing failed:',
			error instanceof Error ? error.message : 'unknown error'
		);
		return jsonResponse({ error: 'Webhook processing failed' }, 500);
	}
};
