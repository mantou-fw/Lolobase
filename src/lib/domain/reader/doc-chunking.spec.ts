import { describe, expect, it } from 'vitest';
import { chunkMarkdownDocument } from './doc-chunking.js';

describe('heading-aware Markdown chunking', () => {
	it('splits sections by heading, preserves heading paths and renderer-compatible anchors', () => {
		const markdown = [
			'# Guide',
			'',
			'Intro paragraph.',
			'',
			'## Install',
			'',
			'Install steps.',
			'```bash',
			'# not a heading',
			'echo hi',
			'```',
			'',
			'### Linux',
			'',
			'Use apt.',
			'',
			'## Install',
			'',
			'Second install section.'
		].join('\n');
		const chunks = chunkMarkdownDocument(markdown, { maxChars: 600, overlapChars: 40 });
		expect(chunks.map((chunk) => chunk.anchor)).toEqual(['guide', 'install', 'linux', 'install-1']);
		expect(chunks[0]).toMatchObject({ headingPath: ['Guide'], heading: 'Guide' });
		expect(chunks[0]!.content).toContain('Intro paragraph.');
		expect(chunks[1]).toMatchObject({
			headingPath: ['Guide', 'Install'],
			heading: 'Guide > Install'
		});
		expect(chunks[1]!.content).toContain('# not a heading');
		expect(chunks[2]).toMatchObject({
			headingPath: ['Guide', 'Install', 'Linux'],
			heading: 'Guide > Install > Linux'
		});
		expect(chunks[3]!.headingPath).toEqual(['Guide', 'Install']);
		expect(chunks[3]!.content).toContain('Second install section.');
		expect(chunks.every((chunk) => chunk.chunkIndex >= 0)).toBe(true);
		expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual([0, 1, 2, 3]);
	});

	it('bounds long sections and keeps deterministic overlapping chunks', () => {
		const words = Array.from({ length: 180 }, (_, index) => `word${index}`).join(' ');
		const markdown = `# Long Section\n\n${words}`;
		const first = chunkMarkdownDocument(markdown, { maxChars: 240, overlapChars: 50 });
		const second = chunkMarkdownDocument(markdown, { maxChars: 240, overlapChars: 50 });
		expect(first.length).toBeGreaterThan(2);
		expect(first).toEqual(second);
		for (const chunk of first) {
			expect(chunk.content.length).toBeLessThanOrEqual(240);
			expect(chunk.content.length).toBeGreaterThan(0);
			expect(chunk.anchor).toBe('long-section');
			expect(chunk.heading).toBe('Long Section');
			expect(chunk.tokenCount).toBeGreaterThanOrEqual(1);
		}
		const covered = new Set(first.flatMap((chunk) => chunk.content.split(/\s+/)));
		for (const word of ['word0', 'word90', 'word179']) {
			expect(covered.has(word)).toBe(true);
		}
		expect(first[0]!.content).not.toBe(first[1]!.content);
	});
});
