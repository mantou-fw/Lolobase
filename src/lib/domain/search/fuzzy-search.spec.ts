import { describe, expect, it } from 'vitest';
import {
	buildHighlightSegments,
	damerauLevenshtein,
	scoreHybridSearchDocument,
	scoreSubsequence,
	tokenizeSearchQuery
} from './fuzzy-search.js';

describe('Hybrid Fuzzy & CJK Search Engine', () => {
	it('computes bounded Damerau-Levenshtein distance including transpositions', () => {
		expect(damerauLevenshtein('proxmox', 'promox', 2)).toBe(1);
		expect(damerauLevenshtein('postgresql', 'postgresq', 2)).toBe(1);
		expect(damerauLevenshtein('svelte', 'svlete', 2)).toBe(1);
		expect(damerauLevenshtein('completely', 'different', 2)).toBeGreaterThan(2);
	});

	it('matches acronyms and subsequences like Obsidian Quick Switcher', () => {
		expect(scoreSubsequence('kg', 'Knowledge Graph')).toBeGreaterThan(6);
		expect(scoreSubsequence('sk', 'SvelteKit Guide')).toBeGreaterThan(6);
		expect(scoreSubsequence('xyz', 'Knowledge Graph')).toBe(0);
	});

	it('tokenizes CJK queries into phrases and 2-grams without spaces', () => {
		const tokens = tokenizeSearchQuery('知識圖譜部署');
		const values = tokens.map((t) => t.value);
		expect(values).toContain('知識圖譜部署');
		expect(values).toContain('知識');
		expect(values).toContain('圖譜');
		expect(values).toContain('部署');
	});

	it('ranks exact matches above typo fuzzy matches and still finds typos', () => {
		const doc = {
			title: 'Proxmox LXC Deployment',
			path: 'guides/proxmox-deploy',
			description: 'Deploy SvelteKit and PostgreSQL on Proxmox',
			tags: ['proxmox', 'postgresql'],
			content: 'Use Terraform and pnpm deploy:proxmox for zero-downtime updates.'
		};

		const exact = scoreHybridSearchDocument(doc, 'proxmox', 0);
		const typo = scoreHybridSearchDocument(doc, 'promox', 0);
		const doubleTypo = scoreHybridSearchDocument(doc, 'postgressql', 0);

		expect(exact.matchType).toBe('exact');
		expect(typo.score).toBeGreaterThan(0);
		expect(typo.matchType).toBe('fuzzy');
		expect(typo.matchedTerms).toContain('proxmox');
		expect(exact.score).toBeGreaterThan(typo.score);
		expect(doubleTypo.score).toBeGreaterThan(0);
		expect(doubleTypo.matchedTerms).toContain('postgresql');
	});

	it('matches CJK partial queries and blends PostgreSQL BM25 scores', () => {
		const doc = {
			title: '知識圖譜架構指南',
			path: 'architecture/knowledge-graph',
			description: '探討 PostgreSQL page_links 圖形關聯',
			tags: ['graph', '知識圖譜'],
			content: '透過 [[wikilinks]] 建立自動知識關聯與模糊搜尋。'
		};

		const cjkHit = scoreHybridSearchDocument(doc, '圖譜關聯', 0);
		expect(cjkHit.score).toBeGreaterThan(0);

		const withBm25 = scoreHybridSearchDocument(doc, 'postgres', 1.2);
		const withoutBm25 = scoreHybridSearchDocument(doc, 'postgres', 0);
		expect(withBm25.score).toBeGreaterThan(withoutBm25.score);
	});

	it('builds safe highlight segments without regex injection issues', () => {
		const segments = buildHighlightSegments('Deploy PostgreSQL (v17) on Proxmox', ['postgresql', '(v17)']);
		expect(segments.some((s) => s.highlighted && s.text === 'PostgreSQL')).toBe(true);
		expect(segments.some((s) => s.highlighted && s.text === '(v17)')).toBe(true);
		expect(segments.map((s) => s.text).join('')).toBe('Deploy PostgreSQL (v17) on Proxmox');
	});
});
