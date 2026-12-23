/** HTTP cache helpers shared by public handlers and hooks.server.ts. */

function normalizeEtag(value: string): string {
	const trimmed = value.trim();
	return trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed;
}

/** Returns true when an If-None-Match header accepts the given strong/weak ETag. */
export function etagMatches(ifNoneMatch: string | null | undefined, etag: string | null | undefined): boolean {
	if (!ifNoneMatch || !etag) return false;
	const target = normalizeEtag(etag);
	if (!target) return false;
	for (const raw of ifNoneMatch.split(',')) {
		const candidate = raw.trim();
		if (!candidate) continue;
		if (candidate === '*') return true;
		if (normalizeEtag(candidate) === target) return true;
	}
	return false;
}

/** Build headers for a bodiless 304 response matching a cached 200 response. */
export function buildNotModifiedHeaders(source: Headers): Headers {
	const headers = new Headers(source);
	headers.delete('content-type');
	headers.delete('content-length');
	headers.delete('content-disposition');
	headers.delete('content-encoding');
	headers.delete('content-language');
	headers.delete('content-range');
	return headers;
}
