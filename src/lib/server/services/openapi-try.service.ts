import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { getServerConfig } from '../config/env.js';
import { assertSafeOpenApiTarget, isUrlAllowedByBase } from './openapi.service.js';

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
	rateLimitKey?: string;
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
const RATE_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 20;
const MAX_CONCURRENT_PER_KEY = 2;
const MAX_CONCURRENT_GLOBAL = 8;

interface RateBucket {
	hits: number[];
	active: number;
}

const rateBuckets = new Map<string, RateBucket>();
const coarseRateBuckets = new Map<string, number[]>();
let globalActive = 0;

export function resetOpenApiTryRateLimits(): void {
	rateBuckets.clear();
	coarseRateBuckets.clear();
	globalActive = 0;
}

function pruneRateBuckets(now: number): void {
	if (rateBuckets.size > 200) {
		for (const [key, bucket] of rateBuckets) {
			if (bucket.active === 0 && bucket.hits.every((hit) => now - hit >= RATE_WINDOW_MS)) {
				rateBuckets.delete(key);
			}
		}
	}
	if (coarseRateBuckets.size > 200) {
		for (const [key, hits] of coarseRateBuckets) {
			if (hits.every((hit) => now - hit >= RATE_WINDOW_MS)) coarseRateBuckets.delete(key);
		}
	}
}

/** Coarse endpoint limiter applied before request/DB/manifest processing. */
export function consumeOpenApiTryCoarseSlot(
	key: string,
	limit = 60,
	windowMs = RATE_WINDOW_MS
): void {
	const now = Date.now();
	pruneRateBuckets(now);
	const hits = (coarseRateBuckets.get(key) ?? []).filter((hit) => now - hit < windowMs);
	if (hits.length >= limit) {
		coarseRateBuckets.set(key, hits);
		throw new Error('Try-it-out rate limit exceeded');
	}
	hits.push(now);
	coarseRateBuckets.set(key, hits);
}

function acquireRateSlot(key: string): () => void {
	const now = Date.now();
	pruneRateBuckets(now);
	let bucket = rateBuckets.get(key);
	if (!bucket) {
		bucket = { hits: [], active: 0 };
		rateBuckets.set(key, bucket);
	}
	bucket.hits = bucket.hits.filter((timestamp) => now - timestamp < RATE_WINDOW_MS);
	if (bucket.hits.length >= MAX_REQUESTS_PER_WINDOW) {
		throw new Error('Try-it-out rate limit exceeded');
	}
	if (bucket.active >= MAX_CONCURRENT_PER_KEY || globalActive >= MAX_CONCURRENT_GLOBAL) {
		throw new Error('Try-it-out concurrency limit exceeded');
	}
	bucket.hits.push(now);
	bucket.active += 1;
	globalActive += 1;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const current = rateBuckets.get(key);
		if (current) current.active = Math.max(0, current.active - 1);
		globalActive = Math.max(0, globalActive - 1);
	};
}

function isBaseUrlWithin(candidate: URL, allowedBaseUrl: string): boolean {
	return isUrlAllowedByBase(candidate, allowedBaseUrl);
}

/**
 * Operator env allowlist is authoritative. Workspace manifest URLs may only
 * narrow an operator allowlisted base URL; they can never expand it.
 */
export function getConfiguredOpenApiAllowedBaseUrls(manifestAllowed: string[] = []): string[] {
	const operatorAllowed = getServerConfig().openApiAllowedBaseUrls;
	if (operatorAllowed.length === 0) return [];
	if (manifestAllowed.length === 0) return operatorAllowed;
	return manifestAllowed.filter((entry) => {
		try {
			const candidate = new URL(entry);
			return operatorAllowed.some((base) => isBaseUrlWithin(candidate, base));
		} catch {
			return false;
		}
	});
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

type PinnedLookupCallback = (
	error: NodeJS.ErrnoException | null,
	address: string | Array<{ address: string; family: number }>,
	family?: number
) => void;

export interface PinnedLookup {
	(hostname: string, callback: PinnedLookupCallback): void;
	(hostname: string, options: unknown, callback: PinnedLookupCallback): void;
}

export function createPinnedLookup(addresses: string[]): PinnedLookup {
	const resolved = addresses
		.map((address) => ({ address: address.trim(), family: isIP(address.trim()) }))
		.filter((entry) => entry.family === 4 || entry.family === 6) as Array<{
		address: string;
		family: 4 | 6;
	}>;
	return ((
		_hostname: string,
		optionsOrCallback: unknown,
		maybeCallback?: PinnedLookupCallback
	): void => {
		const callback =
			typeof optionsOrCallback === 'function'
				? (optionsOrCallback as PinnedLookupCallback)
				: maybeCallback;
		if (!callback) return;
		const options =
			typeof optionsOrCallback === 'function' || optionsOrCallback === undefined
				? {}
				: optionsOrCallback;
		const requestedFamily =
			typeof options === 'number'
				? options
				: typeof options === 'object' && options !== null && 'family' in options
					? Number((options as { family?: unknown }).family)
					: 0;
		const wantsAll =
			typeof options === 'object' &&
			options !== null &&
			typeof (options as { all?: unknown }).all === 'boolean'
				? Boolean((options as { all?: boolean }).all)
				: false;
		const candidates =
			requestedFamily === 4 || requestedFamily === 6
				? resolved.filter((entry) => entry.family === requestedFamily)
				: resolved;
		if (candidates.length === 0) {
			callback(
				new Error(
					requestedFamily === 4 || requestedFamily === 6
						? `No pinned IPv${requestedFamily} addresses available`
						: 'No pinned addresses available'
				),
				''
			);
			return;
		}
		if (wantsAll) {
			callback(null, candidates);
			return;
		}
		callback(null, candidates[0]!.address, candidates[0]!.family);
	}) as PinnedLookup;
}

export function performPinnedHttpRequest(
	url: URL,
	addresses: string[],
	options: {
		method: string;
		headers: Record<string, string>;
		body: string;
		timeoutMs: number;
		maxBytes: number;
		rejectUnauthorized?: boolean;
		servername?: string;
	}
): Promise<OpenApiTryItOutResult> {
	return new Promise((resolve, reject) => {
		let settled = false;
		let overallTimer: ReturnType<typeof setTimeout> | undefined;
		const finish = (callback: () => void) => {
			if (settled) return;
			settled = true;
			if (overallTimer) clearTimeout(overallTimer);
			callback();
		};
		const fail = (error: Error) => finish(() => reject(error));
		const succeed = (result: OpenApiTryItOutResult) => finish(() => resolve(result));
		const transport = url.protocol === 'https:' ? https : http;
		const hostname = url.hostname.replace(/^\[|\]$/g, '');
		const tlsOptions =
			url.protocol === 'https:'
				? {
						rejectUnauthorized: options.rejectUnauthorized ?? true,
						...(isIP(hostname) ? {} : { servername: options.servername ?? hostname })
					}
				: {};
		const request = transport.request(
			url,
			{
				method: options.method,
				headers: options.headers,
				lookup: createPinnedLookup(addresses) as never,
				...tlsOptions
			},
			(response) => {
				const status = response.statusCode ?? 0;
				if (status >= 300 && status < 400) {
					response.resume();
					fail(new Error('Try-it-out blocked redirect response'));
					return;
				}
				const contentType = String(response.headers['content-type'] ?? 'text/plain');
				const chunks: Buffer[] = [];
				let total = 0;
				let truncated = false;
				response.on('data', (chunk: Buffer | string) => {
					if (settled) return;
					const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
					total += buffer.length;
					if (total > options.maxBytes) {
						const remaining = options.maxBytes - (total - buffer.length);
						if (remaining > 0) chunks.push(buffer.subarray(0, remaining));
						truncated = true;
						succeed({
							status,
							contentType,
							body: Buffer.concat(chunks).toString('utf8'),
							truncated
						});
						response.destroy();
						return;
					}
					chunks.push(buffer);
				});
				response.on('end', () => {
					succeed({
						status,
						contentType,
						body: Buffer.concat(chunks).toString('utf8'),
						truncated
					});
				});
				response.on('error', (error) =>
					fail(new Error(`Try-it-out request failed: ${error.message}`))
				);
			}
		);
		overallTimer = setTimeout(
			() => request.destroy(new Error('Try-it-out request timed out')),
			options.timeoutMs
		);
		request.setTimeout(options.timeoutMs, () =>
			request.destroy(new Error('Try-it-out request timed out'))
		);
		request.on('error', (error) => {
			fail(
				/timed out/i.test(error.message)
					? new Error('Try-it-out request timed out')
					: new Error(`Try-it-out request failed: ${error.message}`)
			);
		});
		if (options.method !== 'GET' && options.method !== 'HEAD' && options.body) {
			request.write(options.body);
		}
		request.end();
	});
}

async function readFetchResponse(
	response: Response,
	maxBytes: number
): Promise<OpenApiTryItOutResult> {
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
	const releaseSlot = acquireRateSlot(options.rateLimitKey || 'default');
	try {
		const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 5000, 100), 10_000);
		const safe = await assertSafeOpenApiTarget(
			input.targetUrl,
			allowedBaseUrls,
			options.resolveHost,
			Math.min(timeoutMs, 2000)
		);
		if (!safe.ok) {
			throw new Error(`Blocked Try-it-out target: ${safe.reason}`);
		}
		const maxBytes = Math.min(
			Math.max(options.maxResponseBytes ?? MAX_RESPONSE_BYTES, 128),
			MAX_RESPONSE_BYTES
		);
		const headers = sanitizeHeaders(input.headers);
		if (options.fetchImpl) {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			try {
				const response = await options.fetchImpl(safe.url, {
					method,
					headers,
					body: method === 'GET' || method === 'HEAD' ? undefined : body || undefined,
					redirect: 'manual',
					signal: controller.signal
				});
				return await readFetchResponse(response, maxBytes);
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
		return await performPinnedHttpRequest(safe.url, safe.addresses, {
			method,
			headers,
			body,
			timeoutMs,
			maxBytes
		});
	} finally {
		releaseSlot();
	}
}
