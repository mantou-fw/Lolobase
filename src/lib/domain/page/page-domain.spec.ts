import { describe, expect, it } from 'vitest';
import {
	buildBreadcrumbs,
	getParentPath,
	getPathSlug,
	isReservedPath,
	isValidPagePath,
	normalizePagePath,
	slugifyTitle
} from './page-path.js';
import { extractInternalLinks, rewriteWikiLinksToMarkdown } from './page-links.js';
import { computeLineDiff, summarizeDiff } from './page-diff.js';
import { buildPageTree, countTreePages } from './page-tree.js';
import type { PageSummary } from './page.types.js';

describe('page-path domain utilities', () => {
	it('normalizes hierarchical paths cleanly', () => {
		expect(normalizePagePath('/Guides/Getting_Started /')).toBe('guides/getting-started');
		expect(normalizePagePath('docs//api---v1/Auth')).toBe('docs/api-v1/auth');
		expect(getParentPath('guides/getting-started')).toBe('guides');
		expect(getPathSlug('guides/getting-started')).toBe('getting-started');
		expect(slugifyTitle('Hello, World! 2026')).toBe('hello-world-2026');
	});

	it('blocks reserved underscore root paths', () => {
		expect(isReservedPath('_settings')).toBe(true);
		expect(isReservedPath('/_api/assets')).toBe(true);
		expect(isReservedPath('guides/intro')).toBe(false);
		expect(isValidPagePath('_new')).toBe(false);
		expect(isValidPagePath('guides/intro')).toBe(true);
	});

	it('builds breadcrumbs with last flag', () => {
		const crumbs = buildBreadcrumbs('engineering/runbooks/deploy');
		expect(crumbs).toEqual([
			{ label: 'Engineering', path: 'engineering', isLast: false },
			{ label: 'Runbooks', path: 'engineering/runbooks', isLast: false },
			{ label: 'Deploy', path: 'engineering/runbooks/deploy', isLast: true }
		]);
	});
});

describe('page-links domain utilities', () => {
	it('extracts WikiLinks and internal markdown links while ignoring code blocks and external URLs', () => {
		const md = [
			'Check [[guides/getting-started|Start]] and [Arch](/architecture/overview#top).',
			'Ignore [External](https://example.com) and [Settings](/_settings).',
			'```md\n[[should-not-parse]]\n```'
		].join('\n');

		expect(extractInternalLinks(md)).toEqual(['guides/getting-started', 'architecture/overview']);
		expect(
			rewriteWikiLinksToMarkdown(
				'See [[guides/getting-started|Start]] and literal `[[guides/getting-started]]`'
			)
		).toBe('See [Start](/guides/getting-started) and literal `[[guides/getting-started]]`');
	});
});

describe('page-diff domain utilities', () => {
	it('preserves both inputs and line numbers for a large rewrite', () => {
		const before = ['head', ...Array(12000).fill('old'), 'tail'];
		const after = ['head', ...Array(16000).fill('new'), 'tail'];
		const lines = computeLineDiff(before.join('\n'), after.join('\n'));
		expect(lines.filter((l) => l.type !== 'added').map((l) => l.content)).toEqual(before);
		expect(lines.filter((l) => l.type !== 'removed').map((l) => l.content)).toEqual(after);
		expect(lines.at(-1)).toMatchObject({ type: 'same', leftLine: before.length, rightLine: after.length });
	});

	it('aligns the suffix after an insertion in a long unchanged document', () => {
		const shared = 'same\n'.repeat(15000);
		const lines = computeLineDiff(shared + 'tail', shared + 'new\ntail');
		expect(summarizeDiff(lines)).toEqual({ unchanged: 15001, added: 1, removed: 0 });
	});
	it('computes line diffs and summary accurately', () => {
		const lines = computeLineDiff('alpha\nbeta\ngamma', 'alpha\nbeta-2\ngamma\ndelta');
		const summary = summarizeDiff(lines);
		expect(summary).toEqual({ added: 2, removed: 1, unchanged: 2 });
	});
});

describe('page-tree domain utilities', () => {
	it('builds nested sorted folders and pages from flat paths', () => {
		const pages: PageSummary[] = [
			{
				id: 'page:1',
				path: 'guides/start',
				title: 'Start',
				description: '',
				icon: '',
				tags: [],
				publishState: 'published',
				isPinned: false,
				isLocked: false,
				createdAt: '2026-01-01T00:00:00Z',
				updatedAt: '2026-01-01T00:00:00Z'
			},
			{
				id: 'page:2',
				path: 'home',
				title: 'Home',
				description: '',
				icon: '',
				tags: [],
				publishState: 'published',
				isPinned: true,
				isLocked: false,
				createdAt: '2026-01-01T00:00:00Z',
				updatedAt: '2026-01-01T00:00:00Z'
			}
		];

		const tree = buildPageTree(pages);
		expect(tree[0].path).toBe('home');
		expect(tree[1].kind).toBe('folder');
		expect(tree[1].path).toBe('guides');
		expect(tree[1].children[0].path).toBe('guides/start');
		expect(countTreePages(tree)).toBe(2);
	});
});
