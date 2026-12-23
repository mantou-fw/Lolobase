import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hardenSvgElement } from '../wiki/svg-sanitize.js';
import {
	CODE_GROUP_STORAGE_KEY,
	enhancePublicMarkdown,
	extractCodeText,
	normalizeStoredLanguage,
	type MarkdownEnhancerStorage
} from './markdown-enhancer.js';

function createRoot(window: Window, html: string): HTMLElement {
	const root = window.document.createElement('div');
	root.innerHTML = html;
	window.document.body.appendChild(root);
	return root as unknown as HTMLElement;
}

function createStorage(initial: Record<string, string> = {}): MarkdownEnhancerStorage & {
	store: Map<string, string>;
} {
	const store = new Map(Object.entries(initial));
	return {
		store,
		getItem: (key) => store.get(key) ?? null,
		setItem: (key, value) => {
			store.set(key, value);
		}
	};
}

function base64(value: string): string {
	return Buffer.from(value, 'utf8').toString('base64');
}

function pressKey(window: Window, target: Element, key: string): void {
	target.dispatchEvent(
		new window.KeyboardEvent('keydown', { key, bubbles: true }) as unknown as Event
	);
}

const windows: Window[] = [];

function makeWindow(): Window {
	const window = new Window();
	windows.push(window);
	return window;
}

afterEach(async () => {
	vi.useRealTimers();
	for (const window of windows.splice(0)) await window.close();
});

const CODE_BLOCK = `<div class="code-block" data-code-block="true" data-language="ts">
<div class="code-block-header"><span class="code-block-title">demo.ts</span><span class="code-block-lang">ts</span></div>
<pre class="shiki shiki-themes code-block-pre" data-language="ts"><code class="language-ts"><span class="line" data-line="1">const x = 1;</span>
<span class="line" data-line="2">console.log(x);</span></code></pre>
</div>`;

describe('public docs markdown enhancer', () => {
	it('copies only the clean code text and shows accessible visual feedback', async () => {
		const window = makeWindow();
		const root = createRoot(window, CODE_BLOCK);
		const copied: string[] = [];
		const handle = enhancePublicMarkdown(root, {
			copyText: (text) => {
				copied.push(text);
				return true;
			},
			feedbackResetMs: 20,
			storage: null
		});
		try {
			const button = root.querySelector<HTMLButtonElement>('.code-block-copy');
			expect(button).not.toBeNull();
			expect(button!.getAttribute('aria-label')).toBe('Copy code');
			button!.click();
			await Promise.resolve();
			expect(copied).toEqual(['const x = 1;\nconsole.log(x);']);
			expect(copied[0]).not.toContain('demo.ts');
			expect(button!.textContent).toBe('Copied');
			expect(button!.getAttribute('aria-label')).toBe('Code copied');
			await new Promise((resolve) => setTimeout(resolve, 60));
			expect(button!.textContent).toBe('Copy');
			expect(button!.getAttribute('aria-label')).toBe('Copy code');
		} finally {
			handle.destroy();
		}
	});

	it('extracts text content from highlighted line spans without UI chrome', () => {
		const window = makeWindow();
		const root = createRoot(window, CODE_BLOCK);
		const code = root.querySelector('code')!;
		expect(extractCodeText(code)).toBe('const x = 1;\nconsole.log(x);');
	});

	it('builds accessible Tabs with click and keyboard arrow navigation', () => {
		const window = makeWindow();
		const root = createRoot(
			window,
			`<div class="mdx-tabs" data-mdx-tabs="true">
				<div class="mdx-tab" role="tabpanel" data-mdx-tab-label="JavaScript"><div class="mdx-tab-label">JavaScript</div><div class="mdx-tab-content">JS pane</div></div>
				<div class="mdx-tab" role="tabpanel" data-mdx-tab-label="Python"><div class="mdx-tab-label">Python</div><div class="mdx-tab-content">PY pane</div></div>
				<div class="mdx-tab" role="tabpanel" data-mdx-tab-label="Rust"><div class="mdx-tab-label">Rust</div><div class="mdx-tab-content">RS pane</div></div>
			</div>`
		);
		const handle = enhancePublicMarkdown(root, { storage: null, copyText: () => true });
		try {
			const tablist = root.querySelector('[role="tablist"]')!;
			expect(tablist).not.toBeNull();
			const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
			const panels = [...root.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
			expect(tabs).toHaveLength(3);
			expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
			expect(tabs[1]!.getAttribute('aria-selected')).toBe('false');
			expect(tabs[0]!.getAttribute('aria-controls')).toBe(panels[0]!.id);
			expect(panels[0]!.getAttribute('aria-labelledby')).toBe(tabs[0]!.id);
			expect(panels[0]!.hasAttribute('hidden')).toBe(false);
			expect(panels[1]!.hasAttribute('hidden')).toBe(true);
			expect(root.querySelectorAll('.mdx-tab-label[hidden]')).toHaveLength(3);

			tabs[1]!.click();
			expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
			expect(tabs[0]!.getAttribute('aria-selected')).toBe('false');
			expect(panels[0]!.hasAttribute('hidden')).toBe(true);
			expect(panels[1]!.hasAttribute('hidden')).toBe(false);

			tabs[1]!.focus();
			pressKey(window, tabs[1]!, 'ArrowRight');
			expect(tabs[2]!.getAttribute('aria-selected')).toBe('true');
			expect(window.document.activeElement).toBe(tabs[2]);

			pressKey(window, tabs[2]!, 'ArrowRight');
			expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');

			pressKey(window, tabs[0]!, 'End');
			expect(tabs[2]!.getAttribute('aria-selected')).toBe('true');

			pressKey(window, tabs[2]!, 'Home');
			expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');

			pressKey(window, tabs[1]!, 'ArrowLeft');
			expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
		} finally {
			handle.destroy();
		}
	});

	it('syncs and persists the preferred CodeGroup language across groups and reloads', () => {
		const window = makeWindow();
		const storage = createStorage();
		const groupHtml = `<div class="mdx-code-group" data-mdx-code-group="true" data-mdx-code-group-title="Install">
			<div class="mdx-code-group-title">Install</div>
			<div class="code-block" data-code-block="true" data-language="bash" data-title="npm"><pre class="code-block-pre" data-language="bash"><code>npm i</code></pre></div>
			<div class="code-block" data-code-block="true" data-language="python"><pre class="code-block-pre" data-language="python"><code>pip install</code></pre></div>
		</div>`;
		// Both groups live under one enhancer root, like blocks on one docs page.
		const rootA = createRoot(window, `${groupHtml}${groupHtml}`);
		const handleA = enhancePublicMarkdown(rootA, {
			storage,
			copyText: () => true
		});
		try {
			const [groupA, groupB] = [...rootA.querySelectorAll<HTMLElement>('.mdx-code-group')];
			const tabsA = [...groupA!.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
			expect(tabsA.map((tab) => tab.textContent)).toEqual(['npm', 'Python']);
			expect(tabsA[0]!.getAttribute('aria-selected')).toBe('true');

			tabsA[1]!.click();
			expect(storage.store.get(CODE_GROUP_STORAGE_KEY)).toBe('python');

			const tabsB = [...groupB!.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
			expect(tabsB[1]!.getAttribute('aria-selected')).toBe('true');
			expect(
				(groupB!.querySelectorAll('[role="tabpanel"]')[1] as HTMLElement).hasAttribute('hidden')
			).toBe(false);

			// A fresh root (new page load) restores the stored preference.
			const rootC = createRoot(window, groupHtml);
			const handleC = enhancePublicMarkdown(rootC, {
				storage,
				copyText: () => true
			});
			try {
				const groupC = rootC.querySelector('.mdx-code-group') as unknown as HTMLElement;
				const tabsC = [...groupC.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
				expect(tabsC[1]!.getAttribute('aria-selected')).toBe('true');
			} finally {
				handleC.destroy();
			}

			// Unrelated languages never activate a panel.
			const rootD = createRoot(
				window,
				`<div class="mdx-code-group" data-mdx-code-group="true"><div class="code-block" data-code-block="true" data-language="go"><pre class="code-block-pre" data-language="go"><code>go</code></pre></div></div>`
			);
			const handleD = enhancePublicMarkdown(rootD, { storage, copyText: () => true });
			try {
				const tab = rootD.querySelector<HTMLButtonElement>('[role="tab"]')!;
				expect(tab.getAttribute('aria-selected')).toBe('true');
			} finally {
				handleD.destroy();
			}
		} finally {
			handleA.destroy();
		}
	});

	it('rejects hostile stored language values', () => {
		expect(normalizeStoredLanguage('javascript')).toBe('javascript');
		expect(normalizeStoredLanguage('  Python ')).toBe('python');
		expect(normalizeStoredLanguage('"><script>alert(1)</script>')).toBe('');
		expect(normalizeStoredLanguage('a'.repeat(64))).toBe('');
		expect(normalizeStoredLanguage(null)).toBe('');
	});

	it('hydrates Mermaid through the strict SVG hardener and strips script/on* payloads', async () => {
		const window = makeWindow();
		const root = createRoot(
			window,
			`<div class="wiki-mermaid wiki-diagram" data-diagram-type="mermaid" data-diagram-source="${base64('flowchart LR\n  A --> B')}"><pre><code>flowchart LR</code></pre></div>`
		);
		const handle = enhancePublicMarkdown(root, {
			storage: null,
			renderMermaid: async () =>
				`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><style>.x{fill:red}</style><text onclick="alert(3)">A</text><rect width="10" height="10" fill="red"/><a href="javascript:alert(4)"><text>B</text></a></svg>`,
			hardenSvg: (svgRoot) => hardenSvgElement(svgRoot)
		});
		try {
			await handle.whenSettled();
			const rendered = root.querySelector('.wiki-mermaid-rendered');
			expect(rendered).not.toBeNull();
			const svg = rendered!.querySelector('svg');
			expect(svg).not.toBeNull();
			expect(root.querySelector('script')).toBeNull();
			expect(root.innerHTML).not.toContain('onload=');
			expect(root.innerHTML).not.toContain('onclick=');
			expect(root.innerHTML).not.toContain('javascript:');
			expect(root.innerHTML).not.toContain('<a');
			expect(svg!.querySelector('rect')).not.toBeNull();
		} finally {
			handle.destroy();
		}
	});

	it('renders a safe error state when Mermaid fails and never throws', async () => {
		const window = makeWindow();
		const root = createRoot(
			window,
			`<div class="wiki-mermaid" data-diagram-type="mermaid" data-diagram-source="${base64('broken')}"><pre><code>broken</code></pre></div>`
		);
		const errors: unknown[] = [];
		const handle = enhancePublicMarkdown(root, {
			storage: null,
			renderMermaid: async () => {
				throw new Error('syntax error');
			},
			hardenSvg: () => undefined,
			onError: (error) => errors.push(error)
		});
		try {
			await handle.whenSettled();
			expect(errors).toHaveLength(1);
			const alert = root.querySelector('[role="alert"]');
			expect(alert).not.toBeNull();
			expect(alert!.textContent).toContain('Unable to render Mermaid');
			expect(root.querySelector('svg')).toBeNull();
		} finally {
			handle.destroy();
		}
	});

	it('cancels pending Mermaid hydration after destroy', async () => {
		const window = makeWindow();
		const root = createRoot(
			window,
			`<div class="wiki-mermaid" data-diagram-type="mermaid" data-diagram-source="${base64('flowchart LR')}"><pre><code>flowchart LR</code></pre></div>`
		);
		let resolveRender: ((svg: string) => void) | undefined;
		const handle = enhancePublicMarkdown(root, {
			storage: null,
			renderMermaid: () =>
				new Promise<string>((resolve) => {
					resolveRender = resolve;
				}),
			hardenSvg: () => undefined
		});
		handle.destroy();
		resolveRender?.('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
		await handle.whenSettled();
		expect(root.querySelector('.wiki-mermaid-rendered')).toBeNull();
		expect(root.textContent).toContain('flowchart LR');
	});

	it('is idempotent across repeated enhancement passes', () => {
		const window = makeWindow();
		const root = createRoot(
			window,
			`${CODE_BLOCK}<div class="mdx-tabs" data-mdx-tabs="true"><div class="mdx-tab" role="tabpanel" data-mdx-tab-label="A"><div class="mdx-tab-content">a</div></div><div class="mdx-tab" role="tabpanel" data-mdx-tab-label="B"><div class="mdx-tab-content">b</div></div></div>`
		);
		const first = enhancePublicMarkdown(root, { storage: null, copyText: () => true });
		first.destroy();
		const second = enhancePublicMarkdown(root, { storage: null, copyText: () => true });
		second.destroy();
		expect(root.querySelectorAll('.code-block-copy')).toHaveLength(1);
		expect(root.querySelectorAll('[role="tablist"]')).toHaveLength(1);
	});
});
