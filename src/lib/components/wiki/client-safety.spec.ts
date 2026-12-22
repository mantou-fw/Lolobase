import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseExcalidrawScene } from '../../domain/drawing/drawing.schema.js';

async function collectJsFiles(rootDir: string): Promise<string[]> {
	const entries = await readdir(rootDir, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		const full = path.join(rootDir, entry.name);
		if (entry.isDirectory()) files.push(...(await collectJsFiles(full)));
		else if (entry.name.endsWith('.js')) files.push(full);
	}
	return files;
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

	it('keeps client-imported drawing modules free of Node-only Buffer usage', async () => {
		const source = await readFile(
			path.resolve('src/lib/domain/drawing/drawing.schema.ts'),
			'utf8'
		);
		expect(source).not.toMatch(/\bBuffer\b/);
		expect(source).toContain('TextEncoder');
	});

	it('does not ship bare Buffer.byteLength in built client chunks when build exists', async () => {
		const clientDir = path.resolve('.svelte-kit/output/client');
		if (!existsSync(clientDir)) return;
		const files = await collectJsFiles(clientDir);
		const offending: string[] = [];
		for (const file of files) {
			const source = await readFile(file, 'utf8');
			if (source.includes('Buffer.byteLength')) offending.push(path.relative(clientDir, file));
		}
		expect(offending).toEqual([]);
	});
});
