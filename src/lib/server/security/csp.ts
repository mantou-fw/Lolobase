import { buildNotModifiedHeaders } from './http-cache.js';

/**
 * CSP composition helpers shared by hooks.server.ts.
 *
 * AMB-P1-11: SvelteKit emits a per-request nonce for its inline hydration
 * bootstrap. Anything that extends the header (S3/CDN origins) must preserve
 * that nonce, and a 304 must never overwrite the cached nonce with a new one.
 */

const NONCE_SOURCE_RE = /'nonce-[^']+'/;

export function cspContainsNonce(header: string | null | undefined): boolean {
	return NONCE_SOURCE_RE.test(header ?? '');
}

export function parseCspDirectives(header: string): Map<string, string[]> {
	const directives = new Map<string, string[]>();
	for (const part of header.split(';')) {
		const tokens = part.trim().split(/\s+/).filter(Boolean);
		if (tokens.length === 0) continue;
		const name = tokens[0]!.toLowerCase();
		if (directives.has(name)) continue;
		directives.set(name, tokens.slice(1));
	}
	return directives;
}

export function serializeCspDirectives(directives: Map<string, string[]>): string {
	return [...directives.entries()]
		.map(([name, sources]) => [name, ...sources].join(' '))
		.join('; ');
}

export function buildStorageHtmlCsp(origins: readonly string[]): string {
	const storageOrigins = origins.join(' ');
	return [
		"default-src 'self'",
		"script-src 'self'",
		"style-src 'self' 'unsafe-inline'",
		`img-src 'self' data: blob: ${storageOrigins}`,
		`media-src 'self' data: blob: ${storageOrigins}`,
		`connect-src 'self' ${storageOrigins}`,
		"font-src 'self' data:",
		"object-src 'none'",
		"base-uri 'self'",
		"frame-ancestors 'self'"
	].join('; ');
}

/**
 * Extend an existing CSP (for example SvelteKit's nonce header) with storage
 * origins. Directives that are missing are created from a safe base; existing
 * sources, including per-request nonces, are never dropped.
 */
export function mergeCspWithStorageOrigins(
	existing: string | null | undefined,
	origins: readonly string[]
): string {
	const header = (existing ?? '').trim();
	if (!header) return buildStorageHtmlCsp(origins);
	const directives = parseCspDirectives(header);
	const appendOrigins = (name: string, base: string[]) => {
		const sources = directives.get(name) ?? [...base];
		for (const origin of origins) {
			if (origin && !sources.includes(origin)) sources.push(origin);
		}
		directives.set(name, sources);
	};
	appendOrigins('img-src', ["'self'", 'data:', 'blob:']);
	appendOrigins('media-src', ["'self'", 'data:', 'blob:']);
	appendOrigins('connect-src', ["'self'"]);
	return serializeCspDirectives(directives);
}

/**
 * A 304 keeps the cached body, so it must also keep the cached nonce. Omit the
 * CSP header from 304 responses (RFC 9110 §15.4.5) instead of emitting a fresh
 * nonce that can never match the cached inline scripts.
 */
export function prepareNotModifiedHeaders(source: Headers): Headers {
	const headers = buildNotModifiedHeaders(source);
	if (cspContainsNonce(headers.get('content-security-policy'))) {
		headers.delete('content-security-policy');
	}
	return headers;
}
