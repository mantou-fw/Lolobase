import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseExcalidrawScene } from '../../domain/drawing/drawing.schema.js';

async function collectFiles(rootDir: string, extensions: string[]): Promise<string[]> {
	const entries = await readdir(rootDir, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		const full = path.join(rootDir, entry.name);
		if (entry.isDirectory()) files.push(...(await collectFiles(full, extensions)));
		else if (extensions.some((extension) => entry.name.endsWith(extension))) files.push(full);
	}
	return files;
}

async function scanClientChunks(clientDir: string): Promise<string[]> {
	if (!existsSync(clientDir)) return [];
	const files = await collectFiles(clientDir, ['.js']);
	const offending: string[] = [];
	for (const file of files) {
		const source = await readFile(file, 'utf8');
		if (source.includes('Buffer.byteLength')) offending.push(path.relative(clientDir, file));
	}
	return offending;
}

/** Shiki internals are stable string literals even after minification. */
const SHIKI_CLIENT_MARKERS = [
	'createHighlighterCoreSync',
	'codeToTokensWithThemes',
	'github-light',
	'github-dark',
	'shiki/core'
];

async function scanClientChunksForMarkers(
	clientDir: string,
	markers: readonly string[]
): Promise<string[]> {
	if (!existsSync(clientDir)) return [];
	const files = await collectFiles(clientDir, ['.js']);
	const offending: string[] = [];
	for (const file of files) {
		const source = await readFile(file, 'utf8');
		if (markers.some((marker) => source.includes(marker))) {
			offending.push(path.relative(clientDir, file));
		}
	}
	return offending;
}

describe('client-path safety', () => {
	it('parses Excalidraw scenes when Buffer is undefined (browser client path)', () => {
		vi.stubGlobal('Buffer', undefined);
		try {
			expect(typeof Buffer).toBe('undefined');
			const scene = parseExcalidrawScene(
				JSON.stringify({
					elements: [
						{
							id: 'browser-rect',
							type: 'rectangle',
							x: 10,
							y: 20,
							width: 100,
							height: 40,
							strokeColor: '#2563eb',
							backgroundColor: '#dbeafe'
						}
					]
				})
			);
			expect(scene.elements).toHaveLength(1);
			expect(scene.elements[0]?.id).toBe('browser-rect');
			expect(parseExcalidrawScene('not-json').elements).toEqual([]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('keeps client-imported source free of Node-only APIs', async () => {
		const roots = [
			path.resolve('src/lib/domain'),
			path.resolve('src/lib/components'),
			path.resolve('src/lib/remote')
		];
		const files: string[] = [];
		for (const root of roots) {
			if (!existsSync(root)) continue;
			files.push(...(await collectFiles(root, ['.ts', '.svelte'])));
		}
		for (const singleFile of ['src/lib/index.ts', 'src/lib/utils.ts']) {
			const resolved = path.resolve(singleFile);
			if (existsSync(resolved)) files.push(resolved);
		}
		const violations: string[] = [];
		for (const file of files) {
			if (/\.(?:spec|test)\.ts$/.test(file)) continue;
			const source = await readFile(file, 'utf8');
			if (
				/\bBuffer\./.test(source) ||
				/\bprocess\./.test(source) ||
				/(?:from\s+|import\s*\(?\s*)['"]node:/.test(source) ||
				/\brequire\s*\(/.test(source)
			) {
				violations.push(path.relative(process.cwd(), file));
			}
		}
		expect(violations).toEqual([]);
		expect(
			await readFile(path.resolve('src/lib/domain/drawing/drawing.schema.ts'), 'utf8')
		).toContain('TextEncoder');
	});

	it('does not ship bare Buffer.byteLength in built client chunks when build exists', async () => {
		const clientDir = path.resolve('.svelte-kit/output/client');
		if (!existsSync(clientDir)) {
			expect(existsSync(clientDir)).toBe(false);
			return;
		}
		expect(await scanClientChunks(clientDir)).toEqual([]);
	});

	it('ships zero Shiki JavaScript to the client bundle when build exists', async () => {
		const clientDir = path.resolve('.svelte-kit/output/client');
		if (!existsSync(clientDir)) {
			expect(existsSync(clientDir)).toBe(false);
			return;
		}
		expect(await scanClientChunksForMarkers(clientDir, SHIKI_CLIENT_MARKERS)).toEqual([]);
	});

	it('keeps the public markdown enhancer free of server-only imports and HTML sinks', async () => {
		const source = await readFile(
			path.resolve('src/lib/components/docs/markdown-enhancer.ts'),
			'utf8'
		);
		expect(source).not.toMatch(/from\s+['"][^'"]*code-highlight/);
		expect(source).not.toMatch(/from\s+['"][^'"]*content-pipeline/);
		expect(source).not.toMatch(/from\s+['"]\#lib\/server/);
		expect(source).not.toMatch(/from\s+['"][^'"]*\/server\//);
		// No HTML sinks and no script creation: everything goes through DOM APIs.
		expect(source).not.toMatch(/\.(?:inner|outer)HTML\s*=|insertAdjacentHTML\(/);
		expect(source).not.toMatch(/createElement\(\s*['"]script/);

		const component = await readFile(
			path.resolve('src/lib/components/docs/PublicMarkdownEnhancer.svelte'),
			'utf8'
		);
		expect(component).not.toMatch(/createElement\(\s*['"]script/);
		expect(component).toContain('hardenSvgElement');
		expect(component).toContain('MERMAID_INIT_OPTIONS');
	});

	it('handles a clean checkout without a built client directory', async () => {
		const missingDir = path.join(os.tmpdir(), `lolobase-missing-client-${Date.now()}`);
		expect(existsSync(missingDir)).toBe(false);
		expect(await scanClientChunks(missingDir)).toEqual([]);
	});
});
