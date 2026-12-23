import { encodePagePathForUrl } from '../page/page-markdown.js';
import { tokenizeSearchQuery } from './fuzzy-search.js';

/**
 * Client-side helpers shared by the public `Ctrl/Cmd+K` search modal
 * (`PublicSearchModal.svelte`) and its unit/component tests. Everything here
 * is pure and safe to bundle for the browser: no server-only imports.
 */

/** Debounce before the modal issues a search request (E3.6). */
export const SEARCH_MODAL_DEBOUNCE_MS = 120;

export interface PublicSearchModalResult {
	path: string;
	anchor: string;
	title: string;
	breadcrumb: string;
	snippet: string;
	score: number;
}

export interface SearchModalStrings {
	dialogLabel: string;
	inputLabel: string;
	inputPlaceholder: string;
	resultsLabel: string;
	shortcutHint: string;
	openSearch: string;
	closeSearch: string;
	hint: string;
	loading: string;
	error: string;
	retry: string;
	noResults: (query: string) => string;
	breadcrumbLabel: string;
}

const EN_STRINGS: SearchModalStrings = {
	dialogLabel: 'Search documentation',
	inputLabel: 'Search public documentation',
	inputPlaceholder: 'Search docs...',
	resultsLabel: 'Search results',
	shortcutHint: 'Ctrl K',
	openSearch: 'Search docs',
	closeSearch: 'Close search',
	hint: 'Search titles, headings and content',
	loading: 'Searching...',
	error: 'Unable to load search results. Please try again.',
	retry: 'Retry',
	noResults: (query) => `No results for "${query}"`,
	breadcrumbLabel: 'Breadcrumb'
};

const ZH_TW_STRINGS: SearchModalStrings = {
	dialogLabel: '搜尋文件',
	inputLabel: '搜尋公開文件',
	inputPlaceholder: '搜尋文件…',
	resultsLabel: '搜尋結果',
	shortcutHint: 'Ctrl K',
	openSearch: '搜尋文件',
	closeSearch: '關閉搜尋',
	hint: '搜尋標題、段落標題與內容',
	loading: '搜尋中…',
	error: '無法載入搜尋結果，請稍後再試。',
	retry: '重試',
	noResults: (query) => `找不到「${query}」的結果`,
	breadcrumbLabel: '路徑'
};

/**
 * Minimal zh-TW/en string table following the repo's convention of shipping
 * English defaults with Traditional Chinese translations where available
 * (`lang` remains a future-ready search parameter in Phase 1).
 */
export function resolveSearchModalStrings(locale?: string | null): SearchModalStrings {
	const normalized = (locale ?? '').trim().toLowerCase();
	if (normalized.startsWith('zh')) return ZH_TW_STRINGS;
	return EN_STRINGS;
}

/** `⌘K` on Apple platforms, `Ctrl K` elsewhere. */
export function resolveShortcutHint(platform?: string | null): string {
	const value = (platform ?? '').toLowerCase();
	return /mac|iphone|ipad|ipod/.test(value) ? '⌘K' : 'Ctrl K';
}

export interface SearchApiQuery {
	query: string;
	version?: string | null;
	tab?: string | null;
	lang?: string | null;
	limit?: number | null;
}

/** `GET /w/{ws}/_api/search?q=...` with the current workspace context. */
export function buildSearchApiUrl(
	workspaceSlug: string,
	options: SearchApiQuery
): string {
	const params = new URLSearchParams();
	params.set('q', options.query);
	if (options.version) params.set('version', options.version);
	if (options.tab) params.set('tab', options.tab);
	if (options.lang) params.set('lang', options.lang);
	if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
		params.set('limit', String(options.limit));
	}
	return `/w/${encodeURIComponent(workspaceSlug)}/_api/search?${params.toString()}`;
}

/** `POST /w/{ws}/_api/search/click` target (T-16 schema: path/anchor/position/query). */
export function buildSearchClickUrl(workspaceSlug: string): string {
	return `/w/${encodeURIComponent(workspaceSlug)}/_api/search/click`;
}

export interface SearchClickPayload {
	path: string;
	anchor: string;
	position: number;
	query: string;
}

/** 1-based `position` plus the page/anchor/query the reader clicked. */
export function buildSearchClickPayload(
	result: Pick<PublicSearchModalResult, 'path' | 'anchor'>,
	position: number,
	query: string
): SearchClickPayload {
	return {
		path: result.path,
		anchor: result.anchor,
		position: Math.max(1, Math.floor(position)),
		query: query.replace(/\s+/g, ' ').trim().slice(0, 256)
	};
}

/**
 * Direct anchor jump into the docs page. Preserves the active `version`
 * context so a search from a versioned docs tree never jumps versions.
 */
export function buildSearchResultHref(
	workspaceSlug: string,
	result: Pick<PublicSearchModalResult, 'path' | 'anchor'>,
	options: { version?: string | null } = {}
): string {
	const base = `/w/${encodeURIComponent(workspaceSlug)}/${encodePagePathForUrl(result.path)}`;
	const params = new URLSearchParams();
	if (options.version) params.set('version', options.version);
	const query = params.toString();
	const search = query ? `?${query}` : '';
	const anchor = result.anchor ? `#${encodeURIComponent(result.anchor)}` : '';
	return `${base}${search}${anchor}`;
}

/** Moves the active listbox option, wrapping at both ends (`-1` = none). */
export function moveActiveIndex(current: number, count: number, delta: 1 | -1): number {
	if (count <= 0) return -1;
	const normalized = Number.isInteger(current) && current >= 0 && current < count ? current : -1;
	if (normalized === -1) return delta === 1 ? 0 : count - 1;
	return (normalized + delta + count) % count;
}

/**
 * Query terms worth highlighting in titles/snippets. Reuses the server's
 * tokenizer so CJK bigrams and mixed zh-TW/en queries highlight consistently.
 */
export function collectHighlightTerms(query: string): string[] {
	const terms: string[] = [];
	const seen = new Set<string>();
	for (const token of tokenizeSearchQuery(query)) {
		if (token.value.length < 2 || seen.has(token.value)) continue;
		seen.add(token.value);
		terms.push(token.value);
		if (terms.length >= 16) break;
	}
	return terms;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function asString(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

/**
 * Defensive decoding of the search API body: a malformed or hostile response
 * degrades to an empty/partial result list instead of crashing the modal.
 */
export function decodeSearchResponse(value: unknown): {
	results: PublicSearchModalResult[];
	error: string | null;
} {
	const record = asRecord(value);
	if (!record) return { results: [], error: 'invalid_response' };
	const error = typeof record.error === 'string' && record.error ? record.error : null;
	if (error) return { results: [], error };
	const rawResults = Array.isArray(record.results) ? record.results : [];
	const results: PublicSearchModalResult[] = [];
	for (const entry of rawResults) {
		const item = asRecord(entry);
		if (!item) continue;
		const path = asString(item.path);
		if (!path) continue;
		results.push({
			path,
			anchor: asString(item.anchor),
			title: asString(item.title) || path,
			breadcrumb: asString(item.breadcrumb),
			snippet: asString(item.snippet),
			score: typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : 0
		});
	}
	return { results, error: null };
}
