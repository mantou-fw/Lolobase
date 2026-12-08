import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveSafeAssetPath, sanitizeOriginalFileName } from './path-guard.js';
import { sanitizeRenderedHtml } from './sanitizer.js';
import { createSessionToken, verifySessionToken } from './session.js';

function collectFiles(dir: string, out: string[] = []): string[] {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === 'server' || entry.name === 'remote') continue;
			collectFiles(fullPath, out);
		} else if (
			/\.(ts|js|svelte)$/.test(entry.name) &&
			!entry.name.includes('.server.') &&
			!entry.name.includes('+server.') &&
			!entry.name.includes('.spec.')
		) {
			out.push(fullPath);
		}
	}
	return out;
}

describe('security guards', () => {
	it('strips XSS script tags, event handlers, and javascript: links', () => {
		const dirty =
			'<p onclick="alert(1)">Hello</p><script>alert(2)</script><a href="javascript:alert(3)">Bad</a><a href="https://svelte.dev">Good</a>';
		const clean = sanitizeRenderedHtml(dirty);
		expect(clean).not.toContain('<script>');
		expect(clean).not.toContain('onclick');
		expect(clean).not.toContain('javascript:');
		expect(clean).toContain('rel="noopener noreferrer"');
	});

	it('prevents path traversal when resolving local asset paths', () => {
		const root = path.resolve('data/assets');
		expect(() => resolveSafeAssetPath(root, '../secret.txt')).toThrow();
		expect(() => resolveSafeAssetPath(root, 'sub/file.png')).toThrow();
		expect(resolveSafeAssetPath(root, 'abc-123.png')).toBe(path.join(root, 'abc-123.png'));
		expect(sanitizeOriginalFileName('../../evil<script>.png')).toBe('evil_script_.png');
	});

	it('signs and verifies session tokens with tamper & expiry checks', () => {
		process.env.WIKI_ADMIN_PASSPHRASE = 'top-secret-local-pass';
		process.env.WIKI_SESSION_SECRET = '0123456789abcdef0123456789abcdef';
		const now = 1_700_000_000_000;
		const token = createSessionToken(now);
		expect(verifySessionToken(token, now + 1000)).toBe(true);
		expect(verifySessionToken(`${token}tampered`, now + 1000)).toBe(false);
		expect(verifySessionToken(token, now + 1000 * 60 * 60 * 24 * 30)).toBe(false);
		delete process.env.WIKI_ADMIN_PASSPHRASE;
		delete process.env.WIKI_SESSION_SECRET;
	});

	it('guarantees zero client-side code imports server-only modules or private env', () => {
		const clientDirs = [
			path.resolve('src/lib/components'),
			path.resolve('src/lib/domain'),
			path.resolve('src/routes')
		];
		const forbiddenPattern = /(#lib\/server|\$lib\/server|\$app\/env\/private|@surrealdb\/node)/;
		const violations: string[] = [];

		for (const dir of clientDirs) {
			for (const file of collectFiles(dir)) {
				const source = fs.readFileSync(file, 'utf8');
				if (forbiddenPattern.test(source)) {
					violations.push(path.relative(process.cwd(), file));
				}
			}
		}

		expect(violations).toEqual([]);
	});
});
