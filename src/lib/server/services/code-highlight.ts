import { createHighlighterCoreSync, type HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import bash from 'shiki/langs/bash.mjs';
import csharp from 'shiki/langs/csharp.mjs';
import cpp from 'shiki/langs/cpp.mjs';
import css from 'shiki/langs/css.mjs';
import diff from 'shiki/langs/diff.mjs';
import dockerfile from 'shiki/langs/dockerfile.mjs';
import go from 'shiki/langs/go.mjs';
import html from 'shiki/langs/html.mjs';
import http from 'shiki/langs/http.mjs';
import java from 'shiki/langs/java.mjs';
import javascript from 'shiki/langs/javascript.mjs';
import jsx from 'shiki/langs/jsx.mjs';
import json from 'shiki/langs/json.mjs';
import kotlin from 'shiki/langs/kotlin.mjs';
import markdown from 'shiki/langs/markdown.mjs';
import php from 'shiki/langs/php.mjs';
import python from 'shiki/langs/python.mjs';
import ruby from 'shiki/langs/ruby.mjs';
import rust from 'shiki/langs/rust.mjs';
import sql from 'shiki/langs/sql.mjs';
import swift from 'shiki/langs/swift.mjs';
import toml from 'shiki/langs/toml.mjs';
import tsx from 'shiki/langs/tsx.mjs';
import typescript from 'shiki/langs/typescript.mjs';
import xml from 'shiki/langs/xml.mjs';
import yaml from 'shiki/langs/yaml.mjs';
import githubDark from 'shiki/themes/github-dark.mjs';
import githubLight from 'shiki/themes/github-light.mjs';

/** Dual light/dark themes; colors are emitted as CSS variables only. */
export const CODE_BLOCK_THEMES = {
	light: 'github-light',
	dark: 'github-dark'
} as const;

/**
 * Curated common grammar set. Every grammar is loaded lazily with the
 * highlighter on the first code block; nothing here is imported by client code.
 */
const LANGUAGE_REGISTRATIONS = [
	bash,
	csharp,
	cpp,
	css,
	diff,
	dockerfile,
	go,
	html,
	http,
	java,
	javascript,
	jsx,
	json,
	kotlin,
	markdown,
	php,
	python,
	ruby,
	rust,
	sql,
	swift,
	toml,
	tsx,
	typescript,
	xml,
	yaml
];

const LANGUAGE_ALIASES: Record<string, string> = {
	'c#': 'csharp',
	'c++': 'cpp',
	cs: 'csharp',
	docker: 'dockerfile',
	golang: 'go',
	htm: 'html',
	js: 'javascript',
	json5: 'json',
	jsonc: 'json',
	kt: 'kotlin',
	md: 'markdown',
	mdx: 'markdown',
	py: 'python',
	rb: 'ruby',
	rs: 'rust',
	sh: 'bash',
	shell: 'bash',
	shellscript: 'bash',
	svg: 'xml',
	ts: 'typescript',
	yml: 'yaml',
	zsh: 'bash'
};

const PLAIN_LANGUAGES = new Set(['', 'none', 'plain', 'plaintext', 'text', 'txt']);

/** Maximum code characters highlighted with Shiki before falling back to escaped text. */
export const MAX_HIGHLIGHT_CHARS = 60_000;
/** Maximum rendered lines before falling back to a single escaped block. */
export const MAX_RENDER_LINES = 5_000;
const MAX_META_LENGTH = 4_096;
const MAX_TITLE_LENGTH = 200;
const MAX_HIGHLIGHT_LINE = 100_000;
const MAX_HIGHLIGHT_LINES = 5_000;

export interface CodeFenceMeta {
	/** Sanitized title/filename text (never HTML). */
	title: string;
	/** Sorted unique 1-based highlighted line numbers. */
	highlightedLines: number[];
	showLineNumbers: boolean;
	diff: boolean;
	wrap: boolean;
	expandable: boolean;
}

const EMPTY_META: CodeFenceMeta = {
	title: '',
	highlightedLines: [],
	showLineNumbers: false,
	diff: false,
	wrap: false,
	expandable: false
};

function parseBooleanFlag(value: string | undefined, fallback: boolean): boolean {
	if (value === undefined) return fallback;
	const normalized = value.trim().toLowerCase();
	if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
	if (['false', '0', 'no', 'off'].includes(normalized)) return false;
	return fallback;
}

function sanitizeTitle(raw: string): string {
	return raw
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, MAX_TITLE_LENGTH);
}

function parseLineSpec(spec: string, lines: Set<number>): void {
	// Only numeric ranges are accepted; anything else in the group is ignored.
	if (!/^[\d,\s-]*$/.test(spec)) return;
	for (const part of spec.split(',')) {
		const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
		if (!match) continue;
		const start = Number(match[1]);
		const end = match[2] === undefined ? start : Number(match[2]);
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) continue;
		if (start < 1 || end < start) continue;
		const boundedEnd = Math.min(end, MAX_HIGHLIGHT_LINE);
		for (let line = start; line <= boundedEnd && lines.size < MAX_HIGHLIGHT_LINES; line += 1) {
			lines.add(line);
		}
	}
}

/**
 * Parse a fenced-code info string (`lang meta`) into structured, bounded
 * metadata. Unknown tokens are ignored and all text is treated as plain text.
 */
export function parseCodeFenceMeta(raw: string | null | undefined): CodeFenceMeta {
	if (typeof raw !== 'string' || !raw) return { ...EMPTY_META };
	const input = raw.slice(0, MAX_META_LENGTH);
	const meta: CodeFenceMeta = { ...EMPTY_META };
	const lines = new Set<number>();
	let cursor = 0;
	while (cursor < input.length) {
		const char = input[cursor]!;
		if (/\s/.test(char)) {
			cursor += 1;
			continue;
		}
		if (char === '{') {
			const end = input.indexOf('}', cursor + 1);
			if (end < 0) break;
			parseLineSpec(input.slice(cursor + 1, end), lines);
			cursor = end + 1;
			continue;
		}
		const keyMatch = /^[A-Za-z][A-Za-z0-9_-]*/.exec(input.slice(cursor));
		if (!keyMatch) {
			cursor += 1;
			continue;
		}
		const key = keyMatch[0]!.toLowerCase();
		cursor += keyMatch[0]!.length;
		while (cursor < input.length && /[ \t]/.test(input[cursor]!)) cursor += 1;
		let value: string | undefined;
		if (input[cursor] === '=') {
			cursor += 1;
			while (cursor < input.length && /[ \t]/.test(input[cursor]!)) cursor += 1;
			const quote = input[cursor];
			if (quote === '"' || quote === "'") {
				cursor += 1;
				let collected = '';
				while (cursor < input.length) {
					const current = input[cursor]!;
					if (current === '\\' && cursor + 1 < input.length) {
						collected += input[cursor + 1]!;
						cursor += 2;
						continue;
					}
					if (current === quote) {
						cursor += 1;
						break;
					}
					collected += current;
					cursor += 1;
				}
				value = collected;
			} else {
				const start = cursor;
				while (cursor < input.length && !/\s/.test(input[cursor]!)) cursor += 1;
				value = input.slice(start, cursor);
			}
		}
		switch (key) {
			case 'title':
			case 'filename':
				if (!meta.title && value !== undefined) meta.title = sanitizeTitle(value);
				break;
			case 'showlinenumbers':
			case 'linenumbers':
				meta.showLineNumbers = parseBooleanFlag(value, true);
				break;
			case 'diff':
				meta.diff = parseBooleanFlag(value, true);
				break;
			case 'wrap':
				meta.wrap = parseBooleanFlag(value, true);
				break;
			case 'expandable':
				meta.expandable = parseBooleanFlag(value, true);
				break;
			default:
				break;
		}
	}
	meta.highlightedLines = [...lines].sort((left, right) => left - right);
	return meta;
}

/** Lowercase and bound a fence language token; unknown values stay plain text. */
export function normalizeCodeLanguage(raw: string | null | undefined): string {
	const trimmed = (raw ?? '').trim().toLowerCase();
	if (!/^[a-z0-9+#._-]{1,32}$/.test(trimmed)) return '';
	if (PLAIN_LANGUAGES.has(trimmed)) return '';
	return LANGUAGE_ALIASES[trimmed] ?? trimmed;
}

function escapeHtmlText(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeHtmlAttribute(value: string): string {
	return escapeHtmlText(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

let highlighter: HighlighterCore | null = null;

function getHighlighter(): HighlighterCore {
	if (!highlighter) {
		highlighter = createHighlighterCoreSync({
			themes: [githubLight, githubDark],
			langs: LANGUAGE_REGISTRATIONS,
			engine: createJavaScriptRegexEngine({ forgiving: true })
		});
	}
	return highlighter;
}

interface ThemeVariantStyle {
	color?: string;
	bgColor?: string;
	fontStyle?: number;
}

interface TokenWithVariants {
	content: string;
	variants: Record<string, ThemeVariantStyle>;
}

const SHIKI_COLOR_RE = /^#[0-9a-f]{3,8}$/i;

function renderToken(token: TokenWithVariants): string {
	const style: string[] = [];
	const classes: string[] = [];
	let fontStyle = 0;
	for (const variant of ['light', 'dark']) {
		const tokenStyle = token.variants[variant];
		if (!tokenStyle) continue;
		if (tokenStyle.color && SHIKI_COLOR_RE.test(tokenStyle.color)) {
			style.push(`--shiki-${variant}:${tokenStyle.color}`);
		}
		if (tokenStyle.bgColor && SHIKI_COLOR_RE.test(tokenStyle.bgColor)) {
			style.push(`--shiki-${variant}-bg:${tokenStyle.bgColor}`);
		}
		if (typeof tokenStyle.fontStyle === 'number' && tokenStyle.fontStyle > 0) {
			fontStyle |= tokenStyle.fontStyle;
		}
	}
	if (fontStyle & 1) classes.push('shiki-italic');
	if (fontStyle & 2) classes.push('shiki-bold');
	if (fontStyle & 4) classes.push('shiki-underline');
	const attrs = [
		classes.length > 0 ? `class="${classes.join(' ')}"` : '',
		style.length > 0 ? `style="${style.join(';')}"` : ''
	]
		.filter(Boolean)
		.join(' ');
	return `<span${attrs ? ` ${attrs}` : ''}>${escapeHtmlText(token.content)}</span>`;
}

function themeColor(
	theme: typeof githubLight | typeof githubDark,
	key: string,
	fallback: string
): string {
	const value = theme.colors?.[key];
	return typeof value === 'string' && SHIKI_COLOR_RE.test(value) ? value : fallback;
}

const RENDER_CACHE_ENTRIES = 256;
const RENDER_CACHE_CHARS = 2_000_000;
const renderCache = new Map<string, { html: string; chars: number }>();
let renderCacheChars = 0;

function rememberRendered(key: string, html: string): string {
	const existing = renderCache.get(key);
	if (existing) {
		renderCache.delete(key);
		renderCacheChars -= existing.chars;
	}
	renderCache.set(key, { html, chars: key.length + html.length });
	renderCacheChars += key.length + html.length;
	while (renderCache.size > RENDER_CACHE_ENTRIES || renderCacheChars > RENDER_CACHE_CHARS) {
		const oldest = renderCache.entries().next().value;
		if (!oldest) break;
		renderCache.delete(oldest[0]);
		renderCacheChars -= oldest[1].chars;
	}
	return html;
}

function renderPlainBlock(code: string, dataLanguage: string): string {
	return `<pre class="code-block-pre"><code${dataLanguage ? ` class="language-${dataLanguage}"` : ''}>${escapeHtmlText(code)}</code></pre>`;
}

/**
 * Render one fenced/indented code block to sanitizer-friendly HTML:
 * Shiki token spans with light/dark CSS variables, line spans carrying
 * `data-line`, and stable fence metadata as `data-*` attributes.
 */
export function renderHighlightedCodeBlock(
	code: string,
	langRaw?: string | null,
	metaRaw?: string | null
): string {
	const meta = parseCodeFenceMeta(metaRaw);
	const lang = normalizeCodeLanguage(langRaw);
	const dataLanguage = lang || 'text';
	const cacheKey = [
		lang,
		meta.title,
		meta.highlightedLines.join(','),
		meta.showLineNumbers ? '1' : '0',
		meta.diff ? '1' : '0',
		meta.wrap ? '1' : '0',
		meta.expandable ? '1' : '0',
		code
	].join('\u0000');
	const cached = renderCache.get(cacheKey);
	if (cached) {
		renderCache.delete(cacheKey);
		renderCache.set(cacheKey, cached);
		return cached.html;
	}

	const normalized = code.replace(/\r\n/g, '\n').replace(/\n$/, '');
	const lines = normalized.split('\n');
	if (lines.length > MAX_RENDER_LINES || normalized.length > MAX_HIGHLIGHT_CHARS * 4) {
		const html = renderPlainBlock(normalized, dataLanguage);
		return rememberRendered(cacheKey, html);
	}

	let tokenLines: TokenWithVariants[][] | null = null;
	if (lang && normalized.length <= MAX_HIGHLIGHT_CHARS) {
		try {
			tokenLines = getHighlighter().codeToTokensWithThemes(normalized, {
				lang,
				themes: {
					light: CODE_BLOCK_THEMES.light,
					dark: CODE_BLOCK_THEMES.dark
				}
			}) as unknown as TokenWithVariants[][];
		} catch {
			tokenLines = null;
		}
	}

	const highlighted = new Set(meta.highlightedLines);
	const lineHtml: string[] = [];
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index]!;
		const lineNumber = index + 1;
		const classes = ['line'];
		if (highlighted.has(lineNumber)) classes.push('highlighted');
		if (meta.diff) {
			const marker = line.charAt(0);
			if (marker === '+') classes.push('diff-add');
			else if (marker === '-') classes.push('diff-remove');
		}
		const tokens = tokenLines?.[index];
		let inner = '';
		if (tokens && tokens.length > 0) {
			for (const token of tokens) inner += renderToken(token);
		} else {
			inner = escapeHtmlText(line);
		}
		const newline = index < lines.length - 1 ? '\n' : '';
		lineHtml.push(
			`<span class="${classes.join(' ')}" data-line="${lineNumber}">${inner}${newline}</span>`
		);
	}

	const preClasses = ['shiki', 'shiki-themes', 'code-block-pre'];
	if (meta.showLineNumbers) preClasses.push('line-numbers');
	if (meta.wrap) preClasses.push('wrap-lines');
	if (meta.diff) preClasses.push('diff-lines');
	const lightForeground = themeColor(githubLight, 'editor.foreground', '#24292e');
	const darkForeground = themeColor(githubDark, 'editor.foreground', '#e1e4e8');
	const lightBackground = themeColor(githubLight, 'editor.background', '#ffffff');
	const darkBackground = themeColor(githubDark, 'editor.background', '#24292e');
	const preStyle = [
		`--shiki-light:${lightForeground}`,
		`--shiki-dark:${darkForeground}`,
		`--shiki-light-bg:${lightBackground}`,
		`--shiki-dark-bg:${darkBackground}`
	].join(';');
	const preAttrs = [
		`class="${preClasses.join(' ')}"`,
		`style="${preStyle}"`,
		`data-language="${escapeHtmlAttribute(dataLanguage)}"`,
		`data-themes="${CODE_BLOCK_THEMES.light} ${CODE_BLOCK_THEMES.dark}"`,
		meta.showLineNumbers ? 'data-line-numbers="true"' : '',
		meta.wrap ? 'data-wrap="true"' : '',
		meta.diff ? 'data-diff="true"' : '',
		meta.highlightedLines.length > 0
			? `data-highlighted-lines="${meta.highlightedLines.join(',')}"`
			: '',
		meta.title ? `aria-label="${escapeHtmlAttribute(`Code: ${meta.title}`)}"` : ''
	]
		.filter(Boolean)
		.join(' ');
	const codeClass = lang ? ` class="language-${escapeHtmlAttribute(lang)}"` : '';
	const preHtml = `<pre ${preAttrs}><code${codeClass}>${lineHtml.join('')}</code></pre>`;

	const wrapperAttrs = [
		'class="code-block"',
		'data-code-block="true"',
		`data-language="${escapeHtmlAttribute(dataLanguage)}"`,
		meta.title ? `data-title="${escapeHtmlAttribute(meta.title)}"` : '',
		meta.expandable ? 'data-expandable="true"' : ''
	]
		.filter(Boolean)
		.join(' ');

	let html: string;
	if (meta.expandable) {
		const summaryLabel = meta.title || 'Show code';
		html = `<div ${wrapperAttrs}><details class="code-block-details"><summary class="code-block-summary"><span class="code-block-title">${escapeHtmlText(summaryLabel)}</span><span class="code-block-lang">${escapeHtmlText(dataLanguage)}</span></summary>${preHtml}</details></div>`;
	} else {
		const header = meta.title
			? `<div class="code-block-header"><span class="code-block-title">${escapeHtmlText(meta.title)}</span><span class="code-block-lang">${escapeHtmlText(dataLanguage)}</span></div>`
			: '';
		html = `<div ${wrapperAttrs}>${header}${preHtml}</div>`;
	}
	return rememberRendered(cacheKey, html);
}

/** Test hook: drop the bounded render cache. */
export function resetCodeHighlightCacheForTests(): void {
	renderCache.clear();
	renderCacheChars = 0;
}
