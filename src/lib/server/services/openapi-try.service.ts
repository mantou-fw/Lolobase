import { getServerConfig } from '../config/env.js';
import { assertSafeOpenApiTarget } from './openapi.service.js';

export interface OpenApiTryItOutInput {
	targetUrl: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
}

export interface OpenApiTryItOutOptions {
	allowedBaseUrls?: string[];
	fetchImpl?: typeof fetch;
	resolveHost?: (hostname: string) => Promise<string[]>;
	timeoutMs?: number;
	maxResponseBytes?: number;
}

export interface OpenApiTryItOutResult {
	status: number;
	contentType: string;
	body: string;
	truncated: boolean;
}

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
const BLOCKED_HEADERS = new Set([
	'host',
	'connection',
	'content-length',
	'transfer-encoding',
	'upgrade',
	'cookie',
	'set-cookie',
	'proxy-authorization'
]);
const MAX_REQUEST_BODY_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 512 * 1024;

export function getConfiguredOpenApiAllowedBaseUrls(manifestAllowed: string[] = []): string[] {
	const configured = getServerConfig().openApiAllowedBaseUrls;
	return [...new Set([...manifestAllowed, ...configured].filter(Boolean))];
}

function sanitizeHeaders(raw: Record<string, string> | undefined): Record<string, string> {
	const headers: Record<string, string> = {};
	if (!raw) return headers;
	let count = 0;
	for (const [rawKey, rawValue] of Object.entries(raw)) {
		if (count >= 30) break;
		const key = rawKey.trim();
		const value = String(rawValue ?? '').trim();
		if (!key || !/^[A-Za-z0-9-]+$/.test(key)) continue;
		if (BLOCKED_HEADERS.has(key.toLowerCase())) continue;
		if (value.length > 2048 || /[\r\n]/.test(value)) continue;
		headers[key] = value;
		count += 1;
	}
	return headers;
}

export async function tryOpenApiRequest(
	input: OpenApiTryItOutInput,
	options: OpenApiTryItOutOptions = {}
): Promise<OpenApiTryItOutResult> {
	const allowedBaseUrls = options.allowedBaseUrls ?? [];
	if (allowedBaseUrls.length === 0) {
		throw new Error('Try-it-out is not configured for this workspace');
	}
	const method = (input.method ?? 'GET').toUpperCase();
	if (!ALLOWED_METHODS.has(method)) {
		throw new Error(`Method ${method} is not allowed for Try-it-out`);
	}
	const body = input.body ?? '';
	if (Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BODY_BYTES) {
		throw new Error('Try-it-out request body is too large');
	}
	const safe = await assertSafeOpenApiTarget(input.targetUrl, allowedBaseUrls, options.resolveHost);
	if (!safe.ok) {
		throw new Error(`Blocked Try-it-out target: ${safe.reason}`);
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 5000, 100), 10_000);
	const maxBytes = Math.min(Math.max(options.maxResponseBytes ?? MAX_RESPONSE_BYTES, 128), MAX_RESPONSE_BYTES);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetchImpl(safe.url, {
			method,
			headers: sanitizeHeaders(input.headers),
			body: method === 'GET' || method === 'HEAD' ? undefined : body || undefined,
			redirect: 'manual',
			signal: controller.signal
		});
		if (response.status >= 300 && response.status < 400) {
			throw new Error('Try-it-out blocked redirect response');
		}
		const contentType = response.headers.get('content-type') ?? 'text/plain';
		let text = '';
		let truncated = false;
		if (response.body) {
			const reader = response.body.getReader();
			const chunks: Uint8Array[] = [];
			let total = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value) continue;
				total += value.byteLength;
				if (total > maxBytes) {
					const remaining = maxBytes - (total - value.byteLength);
					if (remaining > 0) chunks.push(value.slice(0, remaining));
					truncated = true;
					await reader.cancel().catch(() => undefined);
					break;
				}
				chunks.push(value);
			}
			text = new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
		} else {
			text = await response.text();
			if (Buffer.byteLength(text, 'utf8') > maxBytes) {
				text = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
				truncated = true;
			}
		}
		return { status: response.status, contentType, body: text, truncated };
	} catch (error) {
		if (error instanceof Error && /redirect/i.test(error.message)) throw error;
		throw new Error(
			error instanceof Error && error.name === 'AbortError'
				? 'Try-it-out request timed out'
				: `Try-it-out request failed: ${error instanceof Error ? error.message : 'unknown error'}`
		);
	} finally {
		clearTimeout(timer);
	}
}
