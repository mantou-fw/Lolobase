import { fetchKrokiSvg } from '#lib/server/services/diagram.service.js';
import type { RequestHandler } from './$types';

const RATE_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 60;
const MAX_RATE_BUCKETS = 500;
const MAX_CACHE_ENTRIES = 100;
const CACHE_TTL_MS = 5 * 60_000;
const MAX_CONCURRENT_FETCHES = 4;
const rateBuckets = new Map<string, number[]>();
const responseCache = new Map<string, { svg: string; expiresAt: number }>();
let activeFetches = 0;

function pruneRateBuckets(now: number): void {
	for (const [key, hits] of rateBuckets) {
		if (hits.every((hit) => now - hit >= RATE_WINDOW_MS)) rateBuckets.delete(key);
	}
	while (rateBuckets.size > MAX_RATE_BUCKETS) {
		const oldest = rateBuckets.keys().next().value;
		if (oldest === undefined) break;
		rateBuckets.delete(oldest);
	}
}

function consumeRateSlot(rawKey: string): boolean {
	const now = Date.now();
	pruneRateBuckets(now);
	const hits = (rateBuckets.get(rawKey) ?? []).filter((hit) => now - hit < RATE_WINDOW_MS);
	if (hits.length >= MAX_REQUESTS_PER_WINDOW) {
		rateBuckets.set(rawKey, hits);
		return false;
	}
	hits.push(now);
	rateBuckets.set(rawKey, hits);
	return true;
}

function pruneResponseCache(now: number): void {
	for (const [key, entry] of responseCache) {
		if (entry.expiresAt <= now) responseCache.delete(key);
	}
	while (responseCache.size > MAX_CACHE_ENTRIES) {
		const oldest = responseCache.keys().next().value;
		if (oldest === undefined) break;
		responseCache.delete(oldest);
	}
}

function createFallbackSvg(diagramType: string, reason: string): string {
	const safeType = diagramType.replace(/[^a-z0-9_-]/gi, '');
	const safeReason = reason.replace(/[<>&"']/g, '').slice(0, 120);
	return `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="96" viewBox="0 0 520 96">
		<rect x="1" y="1" width="518" height="94" rx="8" fill="#18181b" stroke="#3f3f46" />
		<text x="20" y="38" fill="#f4f4f5" font-size="13" font-family="ui-sans-serif, system-ui, sans-serif" font-weight="600">
			Diagram renderer (${safeType}) unavailable
		</text>
		<text x="20" y="62" fill="#a1a1aa" font-size="11" font-family="ui-monospace, monospace">
			${safeReason}
		</text>
	</svg>`;
}

const SVG_RESPONSE_SECURITY_HEADERS = {
	'Content-Security-Policy': "default-src 'none'; sandbox",
	'X-Content-Type-Options': 'nosniff'
};

const SVG_RESPONSE_HEADERS = {
	...SVG_RESPONSE_SECURITY_HEADERS,
	'Content-Type': 'image/svg+xml; charset=utf-8',
	'Content-Disposition': 'inline; filename="diagram.svg"'
};

function createPlainErrorResponse(message: string, status: number, retryAfter?: string): Response {
	return new Response(message, {
		status,
		headers: {
			...SVG_RESPONSE_SECURITY_HEADERS,
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'no-store',
			...(retryAfter ? { 'Retry-After': retryAfter } : {})
		}
	});
}

export const GET: RequestHandler = async ({ params, getClientAddress }) => {
	let clientKey = '';
	try {
		clientKey = getClientAddress()?.trim() || '';
	} catch {
		clientKey = '';
	}
	if (!consumeRateSlot(clientKey || 'shared')) {
		return createPlainErrorResponse('Too many diagram render requests', 429, '60');
	}
	const cacheKey = `${params.type}:${params.payload}`;
	const now = Date.now();
	const cached = responseCache.get(cacheKey);
	if (cached && cached.expiresAt > now) {
		return new Response(cached.svg, {
			headers: {
				...SVG_RESPONSE_HEADERS,
				'Cache-Control': 'public, max-age=86400'
			}
		});
	}
	if (activeFetches >= MAX_CONCURRENT_FETCHES) {
		return createPlainErrorResponse('Diagram renderer is busy', 503, '10');
	}
	activeFetches += 1;
	try {
		const svg = await fetchKrokiSvg(params.type, params.payload);
		pruneResponseCache(now);
		responseCache.set(cacheKey, { svg, expiresAt: now + CACHE_TTL_MS });
		return new Response(svg, {
			headers: {
				...SVG_RESPONSE_HEADERS,
				'Cache-Control': 'public, max-age=86400'
			}
		});
	} catch {
		return new Response(createFallbackSvg(params.type, 'Diagram renderer unavailable'), {
			status: 200,
			headers: {
				...SVG_RESPONSE_HEADERS,
				'Cache-Control': 'no-store'
			}
		});
	} finally {
		activeFetches = Math.max(0, activeFetches - 1);
	}
};
