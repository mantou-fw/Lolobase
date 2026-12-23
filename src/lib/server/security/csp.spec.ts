import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	buildStorageHtmlCsp,
	cspContainsNonce,
	mergeCspWithStorageOrigins,
	parseCspDirectives,
	prepareNotModifiedHeaders,
	serializeCspDirectives
} from './csp.js';

const SVELTEKIT_CSP =
	"script-src 'self' 'nonce-QWJjRGVmMTIzNDU2'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'";

describe('CSP composition for SvelteKit nonce + storage origins (AMB-P1-11)', () => {
	it('keeps the per-request nonce while extending storage origins', () => {
		const merged = mergeCspWithStorageOrigins(SVELTEKIT_CSP, [
			'https://s3.internal.example',
			'https://cdn.example.com'
		]);
		expect(merged).toContain("'nonce-QWJjRGVmMTIzNDU2'");
		expect(merged).toContain("script-src 'self' 'nonce-QWJjRGVmMTIzNDU2'");
		expect(merged).toMatch(/img-src [^;]*https:\/\/s3\.internal\.example/);
		expect(merged).toMatch(/img-src [^;]*https:\/\/cdn\.example\.com/);
		expect(merged).toMatch(/media-src [^;]*https:\/\/cdn\.example\.com/);
		expect(merged).toMatch(/connect-src [^;]*https:\/\/s3\.internal\.example/);
		expect(merged).toContain("style-src 'self' 'unsafe-inline'");
		expect(merged).toContain("object-src 'none'");
		// Script execution stays locked down: no unsafe-inline/unsafe-eval.
		expect(merged).not.toMatch(/script-src[^;]*unsafe-inline/);
		expect(merged).not.toMatch(/script-src[^;]*unsafe-eval/);
		expect(merged).not.toMatch(/script-src[^;]*https:/);
	});

	it('falls back to the full storage CSP when SvelteKit emitted no header', () => {
		const csp = mergeCspWithStorageOrigins(null, ['https://s3.internal.example']);
		expect(csp).toBe(buildStorageHtmlCsp(['https://s3.internal.example']));
		expect(csp).toMatch(/script-src 'self'(?:;|$)/);
		expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
		expect(csp).toContain('https://s3.internal.example');
	});

	it('does not duplicate origins or reorder existing sources', () => {
		const existing =
			"script-src 'self' 'nonce-abc'; img-src 'self' https://cdn.example.com; style-src 'self'";
		const merged = mergeCspWithStorageOrigins(existing, [
			'https://cdn.example.com',
			'https://s3.internal.example'
		]);
		const directives = parseCspDirectives(merged);
		expect(directives.get('img-src')).toEqual([
			"'self'",
			'https://cdn.example.com',
			'https://s3.internal.example'
		]);
		for (const name of ['img-src', 'media-src', 'connect-src']) {
			const sources = directives.get(name) ?? [];
			expect(sources.filter((source) => source === 'https://cdn.example.com')).toHaveLength(1);
		}
		expect(directives.get('script-src')).toEqual(["'self'", "'nonce-abc'"]);
	});

	it('round-trips directives through parse/serialize', () => {
		const directives = parseCspDirectives("default-src 'self'; img-src 'self' data:");
		expect(serializeCspDirectives(directives)).toBe("default-src 'self'; img-src 'self' data:");
		expect(parseCspDirectives('').size).toBe(0);
	});

	it('never overwrites a cached nonce on a 304 response', () => {
		const headers = new Headers({
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'public, max-age=0, must-revalidate',
			etag: '"rev-1"',
			'content-security-policy': SVELTEKIT_CSP
		});
		const notModified = prepareNotModifiedHeaders(headers);
		expect(notModified.get('content-security-policy')).toBeNull();
		expect(notModified.get('etag')).toBe('"rev-1"');
		expect(notModified.get('cache-control')).toBe('public, max-age=0, must-revalidate');
		expect(notModified.get('content-type')).toBeNull();
	});

	it('keeps hash-based CSP on 304 responses because hashes stay stable', () => {
		const headers = new Headers({
			'content-security-policy':
				"script-src 'self' 'sha256-abc123'; style-src 'self' 'unsafe-inline'",
			etag: '"rev-1"'
		});
		const notModified = prepareNotModifiedHeaders(headers);
		expect(notModified.get('content-security-policy')).toContain("'sha256-abc123'");
	});

	it('detects nonce sources only', () => {
		expect(cspContainsNonce(SVELTEKIT_CSP)).toBe(true);
		expect(cspContainsNonce("script-src 'self' 'sha256-abc'")).toBe(false);
		expect(cspContainsNonce(null)).toBe(false);
	});

	it('configures SvelteKit nonce mode with a strict script-src', async () => {
		const config = await readFile(path.resolve('vite.config.ts'), 'utf8');
		expect(config).toMatch(/csp:\s*\{/);
		expect(config).toMatch(/mode:\s*'nonce'/);
		expect(config).toMatch(/'script-src':\s*\['self'\]/);
		expect(config).not.toMatch(/'script-src':\s*\[[^\]]*unsafe-inline/);
		expect(config).not.toMatch(/'script-src':\s*\[[^\]]*unsafe-eval/);

		const appTemplate = await readFile(path.resolve('src/app.html'), 'utf8');
		// Any inline app-shell script must be nonce-bound; no bare <script> may exist.
		for (const tag of appTemplate.match(/<script[^>]*>/g) ?? []) {
			expect(tag).toContain('nonce="%sveltekit.nonce%"');
		}
		expect(appTemplate).not.toMatch(/<script(?![^>]*nonce=)/);

		const hooks = await readFile(path.resolve('src/hooks.server.ts'), 'utf8');
		expect(hooks).toContain('mergeCspWithStorageOrigins');
		expect(hooks).toContain('prepareNotModifiedHeaders');
	});
});
