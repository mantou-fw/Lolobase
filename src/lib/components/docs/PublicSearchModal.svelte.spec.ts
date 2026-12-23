import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import PublicSearchModal from './PublicSearchModal.svelte';

interface FetchCall {
	url: string;
	init: RequestInit | undefined;
}

const RESULT_ONE = {
	path: 'guides/install',
	anchor: 'install',
	title: 'Install Guide',
	breadcrumb: 'Guides > Install',
	snippet: 'installation instructions for macOS',
	score: 0.9
};
const RESULT_TWO = {
	path: 'api/reference',
	anchor: 'widgets',
	title: 'Widgets API',
	breadcrumb: 'API > Widgets',
	snippet: 'the widgets endpoint lists all widgets',
	score: 0.4
};

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function createFetchStub(
	handler?: (url: string, init?: RequestInit) => Promise<Response> | Response
): { fetchImpl: typeof fetch; searchCalls: FetchCall[]; clickCalls: FetchCall[] } {
	const searchCalls: FetchCall[] = [];
	const clickCalls: FetchCall[] = [];
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		if (url.includes('/_api/search/click')) {
			clickCalls.push({ url, init });
			return new Response(null, { status: 204 });
		}
		searchCalls.push({ url, init });
		if (handler) return handler(url, init);
		return jsonResponse({ results: [RESULT_ONE, RESULT_TWO] });
	}) as unknown as typeof fetch;
	return { fetchImpl, searchCalls, clickCalls };
}

function renderModal(props: Record<string, unknown> = {}) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const component = mount(PublicSearchModal, {
		target,
		props: { workspaceSlug: 'default', open: false, ...props }
	});
	flushSync();
	return { target, component };
}

async function openWithShortcut(): Promise<HTMLInputElement> {
	window.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })
	);
	flushSync();
	const input = document.querySelector<HTMLInputElement>('input[role="combobox"]');
	if (!input) throw new Error('search input not rendered');
	return input;
}

/** Flush Svelte state updates and their microtask continuations. */
async function settle(): Promise<void> {
	flushSync();
	await Promise.resolve();
	await Promise.resolve();
	flushSync();
}

function typeQuery(input: HTMLInputElement, value: string): void {
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

let mounted: { target: HTMLElement; component: Record<string, unknown> } | null = null;

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	if (mounted) {
		unmount(mounted.component);
		mounted.target.remove();
		mounted = null;
	}
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

describe('PublicSearchModal', () => {
	it('opens with Ctrl/Cmd+K, focuses the combobox, and closes with Escape', async () => {
		const trigger = document.createElement('button');
		document.body.appendChild(trigger);
		trigger.focus();
		const { fetchImpl } = createFetchStub();
		mounted = renderModal({ fetchImpl });

		const input = await openWithShortcut();
		expect(input).toBe(document.activeElement);
		const dialog = document.querySelector('[role="dialog"]');
		expect(dialog).not.toBeNull();
		expect(dialog?.getAttribute('aria-modal')).toBe('true');
		expect(input.getAttribute('aria-expanded')).toBe('true');

		input.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
		);
		// closeDialog() restores focus synchronously, before the closing render.
		expect(document.activeElement).toBe(trigger);
		flushSync();
		expect(document.querySelector('[role="dialog"]')).toBeNull();
	});

	it('debounces 120ms before calling the workspace search API with version context', async () => {
		const { fetchImpl, searchCalls } = createFetchStub();
		mounted = renderModal({ fetchImpl, version: 'v2', tab: 'Guides' });
		const input = await openWithShortcut();

		typeQuery(input, 'install');
		expect(searchCalls).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(119);
		expect(searchCalls).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(searchCalls).toHaveLength(1);
		expect(searchCalls[0]!.url).toBe(
			'/w/default/_api/search?q=install&version=v2&tab=Guides'
		);

		// A newer keystroke cancels the pending request entirely.
		typeQuery(input, 'install guide');
		await vi.advanceTimersByTimeAsync(120);
		expect(searchCalls).toHaveLength(2);
		expect(searchCalls[1]!.url).toContain('q=install+guide');
	});

	it('navigates with arrow keys/Enter to the anchor URL and records a 1-based click', async () => {
		const { fetchImpl, clickCalls } = createFetchStub();
		const navigate = vi.fn();
		mounted = renderModal({ fetchImpl, navigate, version: 'v1' });
		const input = await openWithShortcut();
		typeQuery(input, 'widgets');
		await vi.advanceTimersByTimeAsync(120);
		flushSync();

		const options = document.querySelectorAll('[role="option"]');
		expect(options).toHaveLength(2);
		expect(options[0]!.getAttribute('aria-selected')).toBe('true');

		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		flushSync();
		expect(document.querySelectorAll('[role="option"]')[1]!.getAttribute('aria-selected')).toBe(
			'true'
		);

		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		flushSync();
		await settle();

		expect(navigate).toHaveBeenCalledWith('/w/default/api/reference?version=v1#widgets');
		expect(clickCalls).toHaveLength(1);
		expect(clickCalls[0]!.url).toBe('/w/default/_api/search/click');
		expect(clickCalls[0]!.init?.method).toBe('POST');
		expect(JSON.parse(String(clickCalls[0]!.init?.body))).toEqual({
			path: 'api/reference',
			anchor: 'widgets',
			position: 2,
			query: 'widgets'
		});
	});

	it('wraps selection with ArrowUp and supports direct result clicks', async () => {
		const { fetchImpl, clickCalls } = createFetchStub();
		const navigate = vi.fn();
		mounted = renderModal({ fetchImpl, navigate });
		const input = await openWithShortcut();
		typeQuery(input, 'install');
		await vi.advanceTimersByTimeAsync(120);
		flushSync();

		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		flushSync();
		const options = document.querySelectorAll('[role="option"]');
		expect(options[1]!.getAttribute('aria-selected')).toBe('true');

		(options[1] as HTMLElement).click();
		flushSync();
		await settle();
		expect(navigate).toHaveBeenCalledWith('/w/default/api/reference#widgets');
		expect(JSON.parse(String(clickCalls[0]!.init?.body))).toMatchObject({ position: 2 });
	});

	it('renders error and empty-result states with a retry action', async () => {
		let fail = true;
		const { fetchImpl } = createFetchStub(() =>
			fail ? Promise.reject(new Error('offline')) : jsonResponse({ results: [] })
		);
		mounted = renderModal({ fetchImpl });
		const input = await openWithShortcut();
		typeQuery(input, 'install');
		await vi.advanceTimersByTimeAsync(120);
		flushSync();

		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain('Unable to load search results');
		expect(document.querySelector('[role="option"]')).toBeNull();

		fail = false;
		const retry = Array.from(document.querySelectorAll('button')).find((button) =>
			button.textContent?.includes('Retry')
		);
		retry!.click();
		await vi.advanceTimersByTimeAsync(120);
		flushSync();
		expect(document.querySelector('[role="alert"]')).toBeNull();
		expect(document.body.textContent).toContain('No results for "install"');
	});

	it('renders the loading and empty-query states', async () => {
		let resolveFetch: ((response: Response) => void) | undefined;
		const { fetchImpl } = createFetchStub(
			() => new Promise<Response>((resolve) => (resolveFetch = resolve))
		);
		mounted = renderModal({ fetchImpl });
		const input = await openWithShortcut();
		expect(document.body.textContent).toContain('Search titles, headings and content');

		typeQuery(input, 'install');
		await vi.advanceTimersByTimeAsync(120);
		flushSync();
		expect(document.querySelector('[role="status"]')?.textContent).toContain('Searching');

		resolveFetch?.(jsonResponse({ results: [] }));
		await vi.advanceTimersByTimeAsync(0);
		flushSync();
		expect(document.body.textContent).toContain('No results for "install"');
	});

	it('highlights matched terms with <mark> and escapes hostile titles/snippets', async () => {
		const { fetchImpl } = createFetchStub(() =>
			jsonResponse({
				results: [
					{
						path: 'guides/xss',
						anchor: 'xss',
						title: '<img src=x onerror="alert(1)"> install',
						breadcrumb: 'Guides > XSS',
						snippet: '<script>alert(1)</script> installation',
						score: 1
					}
				]
			})
		);
		mounted = renderModal({ fetchImpl });
		const input = await openWithShortcut();
		typeQuery(input, 'install');
		await vi.advanceTimersByTimeAsync(120);
		flushSync();

		const listbox = document.querySelector('[role="listbox"]');
		expect(listbox).not.toBeNull();
		expect(listbox!.querySelector('img')).toBeNull();
		expect(listbox!.querySelector('script')).toBeNull();
		expect(listbox!.textContent).toContain('<img src=x onerror="alert(1)">');
		expect(listbox!.textContent).toContain('<script>alert(1)</script>');
		expect(listbox!.querySelectorAll('mark').length).toBeGreaterThanOrEqual(2);
		// The modal itself never emits an inline script (CSP script-src 'self').
		expect(document.querySelectorAll('script')).toHaveLength(0);
	});

	it('renders zh-TW UI strings when the locale is zh-TW', async () => {
		const { fetchImpl } = createFetchStub();
		mounted = renderModal({ fetchImpl, locale: 'zh-TW' });
		await openWithShortcut();
		expect(document.body.textContent).toContain('搜尋標題、段落標題與內容');
		expect(
			document.querySelector('input[role="combobox"]')?.getAttribute('aria-label')
		).toBe('搜尋公開文件');
	});
});
