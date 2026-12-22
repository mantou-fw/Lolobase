import { fetchKrokiSvg } from '#lib/server/services/diagram.service.js';
import type { RequestHandler } from './$types';

const RATE_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 60;
const rateBuckets = new Map<string, number[]>();

function consumeRateSlot(rawKey: string): boolean {
	const now = Date.now();
	if (rateBuckets.size > 200) {
		for (const [key, hits] of rateBuckets) {
			if (hits.every((hit) => now - hit >= RATE_WINDOW_MS)) rateBuckets.delete(key);
		}
	}
	const hits = (rateBuckets.get(rawKey) ?? []).filter((hit) => now - hit < RATE_WINDOW_MS);
	if (hits.length >= MAX_REQUESTS_PER_WINDOW) {
		rateBuckets.set(rawKey, hits);
		return false;
	}
	hits.push(now);
	rateBuckets.set(rawKey, hits);
	return true;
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

const SVG_RESPONSE_HEADERS = {
	'Content-Type': 'image/svg+xml; charset=utf-8',
	'Content-Disposition': 'inline; filename="diagram.svg"',
	'Content-Security-Policy': "default-src 'none'; sandbox",
	'X-Content-Type-Options': 'nosniff'
};

export const GET: RequestHandler = async ({ params, getClientAddress }) => {
	let clientKey = '';
	try {
		clientKey = getClientAddress()?.trim() || '';
	} catch {
		clientKey = '';
	}
	if (!consumeRateSlot(clientKey || 'shared')) {
		return new Response('Too many diagram render requests', {
			status: 429,
			headers: {
				...SVG_RESPONSE_HEADERS,
				'Content-Type': 'text/plain; charset=utf-8',
				'Cache-Control': 'no-store',
				'Retry-After': '60'
			}
		});
	}
	try {
		const svg = await fetchKrokiSvg(params.type, params.payload);
		return new Response(svg, {
			headers: {
				...SVG_RESPONSE_HEADERS,
				'Cache-Control': 'public, max-age=86400'
			}
		});
	} catch (err) {
		const reason = err instanceof Error ? err.message : 'Unable to reach Kroki service';
		return new Response(createFallbackSvg(params.type, reason), {
			status: 200,
			headers: {
				...SVG_RESPONSE_HEADERS,
				'Cache-Control': 'no-store'
			}
		});
	}
};
