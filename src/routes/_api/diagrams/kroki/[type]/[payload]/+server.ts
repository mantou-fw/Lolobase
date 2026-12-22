import { fetchKrokiSvg, normalizeKrokiType } from '#lib/server/services/diagram.service.js';
import { BoundedLruCache } from '#lib/server/security/cache.js';
import { krokiRateLimiter } from '#lib/server/security/route-limits.js';
import type { RequestHandler } from './$types';

const CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHE_ENTRIES = 100;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_CONCURRENT_FETCHES = 4;
const responseCache = new BoundedLruCache<string, { svg: string; expiresAt: number }>(
	MAX_CACHE_ENTRIES,
	MAX_CACHE_BYTES,
	(entry) => Buffer.byteLength(entry.svg, 'utf8')
);
let activeFetches = 0;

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
		clientKey = typeof getClientAddress === 'function' ? getClientAddress()?.trim() || '' : '';
	} catch {
		clientKey = '';
	}
	const rate = krokiRateLimiter.consume(clientKey || 'shared');
	if (!rate.allowed) {
		return createPlainErrorResponse(
			'Too many diagram render requests',
			429,
			String(rate.retryAfterSeconds)
		);
	}
	const normalizedType = normalizeKrokiType(params.type) ?? params.type;
	const cacheKey = `${normalizedType}:${params.payload}`;
	const now = Date.now();
	responseCache.prune((entry) => entry.expiresAt <= now);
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
		if (Buffer.byteLength(svg, 'utf8') <= MAX_CACHE_ENTRY_BYTES) {
			responseCache.set(cacheKey, { svg, expiresAt: now + CACHE_TTL_MS });
		}
		return new Response(svg, {
			headers: {
				...SVG_RESPONSE_HEADERS,
				'Cache-Control': 'public, max-age=86400'
			}
		});
	} catch {
		responseCache.prune((entry) => entry.expiresAt <= Date.now());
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
