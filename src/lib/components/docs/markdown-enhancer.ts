/**
 * CSP-safe client enhancement for public docs rendered Markdown/MDX.
 *
 * Every element is created through DOM APIs (never innerHTML), so all
 * behaviour runs from bundled app modules under `script-src 'self'` with zero
 * inline scripts. Syntax highlighting and Mermaid stay server/injected:
 * the Mermaid renderer and strict SVG hardener are supplied by the caller.
 */

export interface MarkdownEnhancerStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

export interface MarkdownEnhancerOptions {
	/** Clipboard writer; defaults to navigator.clipboard with a selection fallback. */
	copyText?: (text: string) => Promise<boolean> | boolean;
	/** Preferred-language persistence; defaults to window.localStorage when usable. */
	storage?: MarkdownEnhancerStorage | null;
	/** Mermaid renderer returning untrusted SVG markup. Required for Mermaid hydration. */
	renderMermaid?: (source: string, element: HTMLElement) => Promise<string>;
	/** Strict SVG allowlist hardener applied before Mermaid SVG enters the document. */
	hardenSvg?: (root: Element) => void;
	/** Non-fatal render failure hook; Mermaid errors never break the page. */
	onError?: (error: unknown, element: HTMLElement) => void;
	/** Copy-button feedback duration in milliseconds (default 1600). */
	feedbackResetMs?: number;
}

export interface MarkdownEnhancerHandle {
	/** Remove listeners and cancel pending async work. */
	destroy(): void;
	/** Resolves when initial Mermaid hydration settles (used by tests). */
	whenSettled(): Promise<void>;
}

/** Cross-page CodeGroup language preference. */
export const CODE_GROUP_STORAGE_KEY = 'lolobase:code-group-language';

const SAFE_LANGUAGE_RE = /^[a-z0-9+#._-]{1,32}$/;

const LANGUAGE_LABELS: Record<string, string> = {
	bash: 'Shell',
	sh: 'Shell',
	shell: 'Shell',
	zsh: 'Shell',
	js: 'JavaScript',
	javascript: 'JavaScript',
	ts: 'TypeScript',
	typescript: 'TypeScript',
	jsx: 'JSX',
	tsx: 'TSX',
	py: 'Python',
	python: 'Python',
	json: 'JSON',
	jsonc: 'JSON',
	yaml: 'YAML',
	yml: 'YAML',
	md: 'Markdown',
	markdown: 'Markdown',
	html: 'HTML',
	css: 'CSS',
	sql: 'SQL',
	go: 'Go',
	rust: 'Rust',
	rb: 'Ruby',
	ruby: 'Ruby',
	php: 'PHP',
	java: 'Java',
	kt: 'Kotlin',
	kotlin: 'Kotlin',
	swift: 'Swift',
	cs: 'C#',
	csharp: 'C#',
	cpp: 'C++',
	text: 'Text',
	txt: 'Text',
	plaintext: 'Text',
	diff: 'Diff',
	dockerfile: 'Dockerfile',
	docker: 'Dockerfile',
	http: 'HTTP',
	xml: 'XML',
	svg: 'SVG',
	toml: 'TOML'
};

function languageLabel(raw: string): string {
	const normalized = raw.trim().toLowerCase();
	if (!normalized) return 'Code';
	return (
		LANGUAGE_LABELS[normalized] ??
		`${normalized.charAt(0).toUpperCase()}${normalized.slice(1)}`
	);
}

/** Accept only bounded language tokens from the DOM or localStorage. */
export function normalizeStoredLanguage(value: string | null | undefined): string {
	const language = (value ?? '').trim().toLowerCase();
	return SAFE_LANGUAGE_RE.test(language) ? language : '';
}

function readStoredLanguage(storage: MarkdownEnhancerStorage | null): string {
	if (!storage) return '';
	try {
		return normalizeStoredLanguage(storage.getItem(CODE_GROUP_STORAGE_KEY));
	} catch {
		return '';
	}
}

function writeStoredLanguage(storage: MarkdownEnhancerStorage | null, language: string): void {
	if (!storage) return;
	try {
		storage.setItem(CODE_GROUP_STORAGE_KEY, language);
	} catch {
		// Blocked storage (private mode/quotas) must never break the page.
	}
}

function resolveDefaultStorage(view: Window | null): MarkdownEnhancerStorage | null {
	try {
		const storage = view?.localStorage;
		if (!storage) return null;
		const probe = '__lolobase_enhancer_probe__';
		storage.setItem(probe, '1');
		storage.removeItem(probe);
		return storage;
	} catch {
		return null;
	}
}

async function defaultCopyText(text: string, doc: Document): Promise<boolean> {
	const clipboard = doc.defaultView?.navigator?.clipboard;
	if (clipboard?.writeText) {
		try {
			await clipboard.writeText(text);
			return true;
		} catch {
			// Fall through to the selection-based fallback.
		}
	}
	try {
		const area = doc.createElement('textarea');
		area.value = text;
		area.setAttribute('readonly', '');
		area.setAttribute('aria-hidden', 'true');
		area.style.position = 'fixed';
		area.style.top = '-1000px';
		area.style.opacity = '0';
		(doc.body ?? doc.documentElement).appendChild(area);
		area.select();
		const copied =
			typeof doc.execCommand === 'function' ? Boolean(doc.execCommand('copy')) : false;
		area.remove();
		return copied;
	} catch {
		return false;
	}
}

let idCounter = 0;

function createDomId(doc: Document, prefix: string): string {
	for (;;) {
		idCounter += 1;
		const id = `${prefix}-${idCounter.toString(36)}`;
		if (!doc.getElementById(id)) return id;
	}
}

function directChildren(parent: Element, selector: string): HTMLElement[] {
	return Array.from(parent.children).filter(
		(child): child is HTMLElement =>
			child.nodeType === 1 && (child as HTMLElement).matches(selector)
	);
}

function elementFrom(target: EventTarget | null): Element | null {
	return target && typeof (target as Element).closest === 'function'
		? (target as Element)
		: null;
}

/** Extract the visible code text only (no line numbers, title, or UI chrome). */
export function extractCodeText(code: Element): string {
	return code.textContent ?? '';
}

function enhanceCopyButtons(
	root: HTMLElement,
	doc: Document,
	copyText: (text: string) => Promise<boolean> | boolean,
	feedbackResetMs: number
): () => void {
	const timers = new Set<ReturnType<typeof setTimeout>>();
	const view = doc.defaultView;
	const schedule = view?.setTimeout ? view.setTimeout.bind(view) : setTimeout;
	const cancel = view?.clearTimeout ? view.clearTimeout.bind(view) : clearTimeout;
	const blocks = Array.from(
		root.querySelectorAll<HTMLElement>('.code-block, pre.code-block-pre')
	);
	for (const block of blocks) {
		if (block.matches('pre.code-block-pre') && block.closest('.code-block')) continue;
		if (block.querySelector('.code-block-copy')) continue;
		const code = block.querySelector('code');
		if (!code) continue;
		const button = doc.createElement('button');
		button.type = 'button';
		button.className = 'code-block-copy';
		button.setAttribute('aria-label', 'Copy code');
		button.setAttribute('title', 'Copy code');
		button.textContent = 'Copy';
		button.addEventListener('click', () => {
			void Promise.resolve(copyText(extractCodeText(code))).then((copied) => {
				button.textContent = copied ? 'Copied' : 'Copy failed';
				button.dataset.copied = copied ? 'true' : 'false';
				button.setAttribute('aria-label', copied ? 'Code copied' : 'Copy failed');
				button.classList.toggle('copied', copied);
				const timer = schedule(() => {
					timers.delete(timer);
					button.textContent = 'Copy';
					button.dataset.copied = 'false';
					button.setAttribute('aria-label', 'Copy code');
					button.classList.remove('copied');
				}, feedbackResetMs);
				timers.add(timer);
			});
		});
		block.insertBefore(button, block.firstChild);
	}
	return () => {
		for (const timer of timers) cancel(timer);
		timers.clear();
	};
}

interface TabController {
	tablist: HTMLElement;
	tabs: HTMLButtonElement[];
	panels: HTMLElement[];
	languages: string[];
	persist: boolean;
	activate: (index: number, options?: { focus?: boolean; persist?: boolean }) => void;
	activateLanguage: (language: string) => boolean;
}

function buildTabController(options: {
	tablist: HTMLElement;
	tabs: HTMLButtonElement[];
	panels: HTMLElement[];
	languages: string[];
	persist: boolean;
	onPersist?: (language: string) => void;
}): TabController {
	const controller: TabController = {
		tablist: options.tablist,
		tabs: options.tabs,
		panels: options.panels,
		languages: options.languages,
		persist: options.persist,
		activate(index, activation = {}) {
			const total = options.panels.length;
			if (total === 0) return;
			const bounded = ((index % total) + total) % total;
			options.tabs.forEach((tab, tabIndex) => {
				const selected = tabIndex === bounded;
				tab.setAttribute('aria-selected', selected ? 'true' : 'false');
				tab.tabIndex = selected ? 0 : -1;
			});
			options.panels.forEach((panel, panelIndex) => {
				if (panelIndex === bounded) panel.removeAttribute('hidden');
				else panel.setAttribute('hidden', '');
			});
			if (activation.focus) options.tabs[bounded]?.focus();
			if (options.persist && activation.persist !== false) {
				const language = options.languages[bounded];
				if (language) options.onPersist?.(language);
			}
		},
		activateLanguage(language) {
			const index = options.languages.indexOf(language);
			if (index < 0) return false;
			controller.activate(index, { persist: false });
			return true;
		}
	};
	return controller;
}

function buildTabButton(doc: Document, label: string): HTMLButtonElement {
	const tab = doc.createElement('button');
	tab.type = 'button';
	tab.className = 'mdx-tablist-tab';
	tab.setAttribute('role', 'tab');
	tab.setAttribute('aria-selected', 'false');
	tab.tabIndex = -1;
	tab.textContent = label;
	return tab;
}

function enhanceTabs(
	root: HTMLElement,
	doc: Document,
	controllers: Map<Element, TabController>
): void {
	const groups = Array.from(root.querySelectorAll<HTMLElement>('.mdx-tabs[data-mdx-tabs]'));
	for (const group of groups) {
		if (group.dataset.enhanced === 'true') continue;
		const panels = directChildren(group, '.mdx-tab');
		if (panels.length === 0) continue;
		group.dataset.enhanced = 'true';
		const tablist = doc.createElement('div');
		tablist.className = 'mdx-tablist';
		tablist.setAttribute('role', 'tablist');
		tablist.setAttribute('aria-label', 'Content tabs');
		const tabs: HTMLButtonElement[] = [];
		panels.forEach((panel, index) => {
			const labelElement = directChildren(panel, '.mdx-tab-label')[0];
			const label = (
				panel.dataset.mdxTabLabel ||
				labelElement?.textContent ||
				`Tab ${index + 1}`
			)
				.replace(/[\u0000-\u001f\u007f]/g, ' ')
				.trim()
				.slice(0, 200) || `Tab ${index + 1}`;
			labelElement?.setAttribute('hidden', '');
			panel.id ||= createDomId(doc, 'mdx-tabpanel');
			panel.tabIndex = 0;
			const tab = buildTabButton(doc, label);
			tab.id = `${panel.id}-tab`;
			tab.setAttribute('aria-controls', panel.id);
			panel.setAttribute('aria-labelledby', tab.id);
			tabs.push(tab);
			tablist.appendChild(tab);
		});
		group.insertBefore(tablist, group.firstChild);
		const controller = buildTabController({
			tablist,
			tabs,
			panels,
			languages: [],
			persist: false
		});
		controllers.set(tablist, controller);
		controller.activate(0, { persist: false });
	}
}

function enhanceCodeGroups(
	root: HTMLElement,
	doc: Document,
	storage: MarkdownEnhancerStorage | null,
	controllers: Map<Element, TabController>,
	codeGroupControllers: Set<TabController>,
	persistLanguage: (language: string) => void
): void {
	const groups = Array.from(
		root.querySelectorAll<HTMLElement>('.mdx-code-group[data-mdx-code-group]')
	);
	for (const group of groups) {
		if (group.dataset.enhanced === 'true') continue;
		group.dataset.enhanced = 'true';
		const blocks = directChildren(group, '.code-block, pre.code-block-pre');
		if (blocks.length === 0) continue;
		const tablist = doc.createElement('div');
		tablist.className = 'mdx-tablist mdx-code-group-tablist';
		tablist.setAttribute('role', 'tablist');
		tablist.setAttribute(
			'aria-label',
			group.dataset.mdxCodeGroupTitle || 'Code examples'
		);
		const tabs: HTMLButtonElement[] = [];
		const panels: HTMLElement[] = [];
		const languages: string[] = [];
		blocks.forEach((block, index) => {
			const pre = block.matches('pre') ? block : block.querySelector('pre');
			const language = normalizeStoredLanguage(
				block.dataset.language ?? pre?.dataset.language ?? ''
			);
			const title =
				(block.dataset.title ?? '').trim() ||
				(language ? languageLabel(language) : `Code ${index + 1}`);
			block.id ||= createDomId(doc, 'code-group-panel');
			block.setAttribute('role', 'tabpanel');
			block.tabIndex = 0;
			const tab = buildTabButton(doc, title);
			tab.id = `${block.id}-tab`;
			tab.setAttribute('aria-controls', block.id);
			block.setAttribute('aria-labelledby', tab.id);
			tabs.push(tab);
			panels.push(block);
			languages.push(language);
			tablist.appendChild(tab);
		});
		const groupTitle = directChildren(group, '.mdx-code-group-title')[0];
		group.insertBefore(tablist, groupTitle ? groupTitle.nextSibling : group.firstChild);
		// A single block has nothing to switch; keep the panel semantics only.
		if (blocks.length < 2) tablist.hidden = true;
		const controller = buildTabController({
			tablist,
			tabs,
			panels,
			languages,
			persist: true,
			onPersist: persistLanguage
		});
		controllers.set(tablist, controller);
		codeGroupControllers.add(controller);
		const preferred = readStoredLanguage(storage);
		if (!preferred || !controller.activateLanguage(preferred)) {
			controller.activate(0, { persist: false });
		}
	}
}

async function hydrateMermaidBlocks(
	root: HTMLElement,
	doc: Document,
	options: MarkdownEnhancerOptions,
	isCancelled: () => boolean
): Promise<void> {
	const render = options.renderMermaid;
	const harden = options.hardenSvg;
	if (!render || !harden) return;
	const blocks = Array.from(
		root.querySelectorAll<HTMLElement>('.wiki-mermaid[data-diagram-source]')
	);
	for (const block of blocks) {
		if (isCancelled()) return;
		if (block.dataset.mermaidEnhanced === 'true') continue;
		block.dataset.mermaidEnhanced = 'true';
		const encoded = block.dataset.diagramSource ?? '';
		if (!encoded) continue;
		try {
			const source = decodeBase64Utf8(encoded);
			const svg = await render(source, block);
			if (isCancelled()) return;
			if (!svg || typeof svg !== 'string') throw new Error('Empty Mermaid output');
			const view = doc.defaultView;
			const parser = view ? new view.DOMParser() : new DOMParser();
			const parsed = parser.parseFromString(svg, 'image/svg+xml');
			const svgRoot = parsed.documentElement;
			if (
				!svgRoot ||
				svgRoot.nodeName.toLowerCase() !== 'svg' ||
				parsed.querySelector('parsererror')
			) {
				throw new Error('Invalid Mermaid SVG output');
			}
			harden(svgRoot);
			const wrapper = doc.createElement('div');
			wrapper.className = 'wiki-mermaid-rendered';
			wrapper.appendChild(doc.importNode(svgRoot, true));
			if (isCancelled()) return;
			block.replaceChildren(wrapper);
		} catch (error) {
			if (isCancelled()) return;
			const message = doc.createElement('div');
			message.className = 'wiki-mermaid-error';
			message.setAttribute('role', 'alert');
			message.textContent = 'Unable to render Mermaid diagram.';
			block.replaceChildren(message);
			options.onError?.(error, block);
		}
	}
}

function decodeBase64Utf8(encoded: string): string {
	const binary = atob(encoded);
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
	return new TextDecoder().decode(bytes);
}

/**
 * Enhance one rendered public-docs content root. Idempotent per element and
 * safe to call again after Svelte replaces the `{@html}` content.
 */
export function enhancePublicMarkdown(
	root: HTMLElement,
	options: MarkdownEnhancerOptions = {}
): MarkdownEnhancerHandle {
	const doc = root.ownerDocument;
	const view = doc.defaultView;
	const storage =
		options.storage === undefined ? resolveDefaultStorage(view) : options.storage;
	const copyText = options.copyText ?? ((text: string) => defaultCopyText(text, doc));
	const controllers = new Map<Element, TabController>();
	const codeGroupControllers = new Set<TabController>();
	const cleanups: Array<() => void> = [];
	let destroyed = false;

	cleanups.push(enhanceCopyButtons(root, doc, copyText, options.feedbackResetMs ?? 1600));

	const persistLanguage = (language: string): void => {
		const normalized = normalizeStoredLanguage(language);
		if (!normalized) return;
		writeStoredLanguage(storage, normalized);
		for (const controller of codeGroupControllers) controller.activateLanguage(normalized);
	};

	enhanceTabs(root, doc, controllers);
	enhanceCodeGroups(root, doc, storage, controllers, codeGroupControllers, persistLanguage);

	const onClick = (event: Event): void => {
		const target = elementFrom(event.target);
		const tab = target?.closest<HTMLElement>('[role="tab"]');
		if (!tab) return;
		const tablist = tab.closest('[role="tablist"]');
		const controller = tablist ? controllers.get(tablist) : undefined;
		if (!controller) return;
		const index = controller.tabs.indexOf(tab as HTMLButtonElement);
		if (index >= 0) controller.activate(index);
	};
	const onKeydown = (event: KeyboardEvent): void => {
		const target = elementFrom(event.target);
		const tab = target?.closest<HTMLElement>('[role="tab"]');
		if (!tab) return;
		const tablist = tab.closest('[role="tablist"]');
		const controller = tablist ? controllers.get(tablist) : undefined;
		if (!controller) return;
		const index = controller.tabs.indexOf(tab as HTMLButtonElement);
		if (index < 0) return;
		const last = controller.tabs.length - 1;
		let next: number | null = null;
		switch (event.key) {
			case 'ArrowRight':
			case 'ArrowDown':
				next = index === last ? 0 : index + 1;
				break;
			case 'ArrowLeft':
			case 'ArrowUp':
				next = index === 0 ? last : index - 1;
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = last;
				break;
			case 'Enter':
			case ' ':
				next = index;
				break;
			default:
				return;
		}
		event.preventDefault();
		controller.activate(next, { focus: true });
	};
	root.addEventListener('click', onClick);
	root.addEventListener('keydown', onKeydown);
	cleanups.push(() => {
		root.removeEventListener('click', onClick);
		root.removeEventListener('keydown', onKeydown);
	});

	const onStorage = (event: StorageEvent): void => {
		if (event.key !== CODE_GROUP_STORAGE_KEY) return;
		const language = normalizeStoredLanguage(event.newValue);
		if (!language) return;
		for (const controller of codeGroupControllers) controller.activateLanguage(language);
	};
	if (view) {
		view.addEventListener('storage', onStorage);
		cleanups.push(() => view.removeEventListener('storage', onStorage));
	}

	const mermaidTask = hydrateMermaidBlocks(root, doc, options, () => destroyed);
	const settled = mermaidTask.then(
		() => undefined,
		() => undefined
	);

	return {
		destroy() {
			if (destroyed) return;
			destroyed = true;
			for (let index = cleanups.length - 1; index >= 0; index -= 1) cleanups[index]!();
			controllers.clear();
			codeGroupControllers.clear();
		},
		whenSettled() {
			return settled;
		}
	};
}
