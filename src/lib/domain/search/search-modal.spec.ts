import { describe, expect, it } from 'vitest';
import {
	buildSearchApiUrl,
	buildSearchClickPayload,
	buildSearchClickUrl,
	buildSearchResultHref,
	collectHighlightTerms,
	decodeSearchResponse,
	moveActiveIndex,
	resolveSearchModalStrings,
	resolveShortcutHint,
	SEARCH_MODAL_DEBOUNCE_MS
} from './search-modal.js';

describe('search modal helpers', () => {
	it('uses a 120ms debounce', () => {
		expect(SEARCH_MODAL_DEBOUNCE_MS).toBe(120);
	});

	it('builds the search API URL with encoded workspace/query and optional context', () => {
		expect(
			buildSearchApiUrl('my docs', { query: '繁體中文 install' })
		).toBe('/w/my%20docs/_api/search?q=%E7%B9%81%E9%AB%94%E4%B8%AD%E6%96%87+install');
		expect(
			buildSearchApiUrl('default', {
				query: 'auth',
				version: 'v1',
				tab: 'API',
				lang: 'zh-TW',
				limit: 20
			})
		).toBe('/w/default/_api/search?q=auth&version=v1&tab=API&lang=zh-TW&limit=20');
		// Empty context values are omitted, never sent as empty filters.
		expect(
			buildSearchApiUrl('default', { query: 'auth', version: '', tab: '', lang: '', limit: null })
		).toBe('/w/default/_api/search?q=auth');
		expect(buildSearchClickUrl('my docs')).toBe('/w/my%20docs/_api/search/click');
	});

	it('builds a direct anchor jump preserving the version context', () => {
		expect(
			buildSearchResultHref('default', { path: 'guides/安裝 guide', anchor: 'setup-1' })
		).toBe('/w/default/guides/%E5%AE%89%E8%A3%9D%20guide#setup-1');
		expect(
			buildSearchResultHref('default', { path: 'api/ref', anchor: '' }, { version: 'v2' })
		).toBe('/w/default/api/ref?version=v2');
		expect(
			buildSearchResultHref('default', { path: 'api/ref', anchor: 'widgets' }, { version: 'v2' })
		).toBe('/w/default/api/ref?version=v2#widgets');
	});

	it('moves the active option with wrapping and resets for empty lists', () => {
		expect(moveActiveIndex(-1, 3, 1)).toBe(0);
		expect(moveActiveIndex(-1, 3, -1)).toBe(2);
		expect(moveActiveIndex(0, 3, 1)).toBe(1);
		expect(moveActiveIndex(2, 3, 1)).toBe(0);
		expect(moveActiveIndex(0, 3, -1)).toBe(2);
		expect(moveActiveIndex(9, 3, 1)).toBe(0);
		expect(moveActiveIndex(0, 0, 1)).toBe(-1);
	});

	it('builds a 1-based click payload within the endpoint limits', () => {
		expect(
			buildSearchClickPayload({ path: 'guides/install', anchor: 'install' }, 3, '  install   guide ')
		).toEqual({ path: 'guides/install', anchor: 'install', position: 3, query: 'install guide' });
		expect(
			buildSearchClickPayload({ path: 'guides/install', anchor: '' }, 0, 'x'.repeat(300))
		).toMatchObject({ position: 1, query: 'x'.repeat(256) });
	});

	it('collects highlight terms for English, zh-TW and mixed queries', () => {
		expect(collectHighlightTerms('authentication middleware')).toEqual([
			'authentication',
			'middleware'
		]);
		const cjk = collectHighlightTerms('繁體中文');
		expect(cjk[0]).toBe('繁體中文');
		expect(cjk).toContain('繁體');
		const mixed = collectHighlightTerms('安裝 install');
		expect(mixed).toContain('安裝');
		expect(mixed).toContain('install');
		expect(collectHighlightTerms('   ')).toEqual([]);
	});

	it('resolves zh-TW/en strings and shortcut hints', () => {
		expect(resolveSearchModalStrings('en-US').openSearch).toBe('Search docs');
		expect(resolveSearchModalStrings('zh-TW').openSearch).toBe('搜尋文件');
		expect(resolveSearchModalStrings('zh-Hant').noResults('安裝')).toBe('找不到「安裝」的結果');
		expect(resolveSearchModalStrings(null).openSearch).toBe('Search docs');
		expect(resolveShortcutHint('MacIntel')).toBe('⌘K');
		expect(resolveShortcutHint('Win32')).toBe('Ctrl K');
		expect(resolveShortcutHint(null)).toBe('Ctrl K');
	});

	it('decodes valid responses and degrades hostile/malformed ones safely', () => {
		const decoded = decodeSearchResponse({
			results: [
				{
					path: 'guides/install',
					anchor: 'install',
					title: 'Install',
					breadcrumb: 'Guides > Install',
					snippet: 'installation instructions',
					score: 0.5
				},
				{ path: '', title: 'dropped' },
				'nonsense',
				{ path: 'missing-fields' }
			]
		});
		expect(decoded.error).toBeNull();
		expect(decoded.results).toHaveLength(2);
		expect(decoded.results[0]).toMatchObject({ path: 'guides/install', anchor: 'install' });
		expect(decoded.results[1]).toMatchObject({
			path: 'missing-fields',
			title: 'missing-fields',
			anchor: '',
			snippet: '',
			score: 0
		});

		expect(decodeSearchResponse(null)).toEqual({ results: [], error: 'invalid_response' });
		expect(decodeSearchResponse({ error: 'Too many requests' })).toEqual({
			results: [],
			error: 'Too many requests'
		});
		expect(decodeSearchResponse({ results: 'nope' })).toEqual({ results: [], error: null });
	});
});
