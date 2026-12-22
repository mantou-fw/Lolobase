import { randomUUID } from 'node:crypto';

export interface MdxBudget {
	snippetRefs: number;
	snippetBytes: number;
	maxSnippetRefs: number;
	maxSnippetBytes: number;
	maxSnippetDepth: number;
	scannedTags: number;
	maxScannedTags: number;
}

export function createMdxBudget(): MdxBudget {
	return {
		snippetRefs: 0,
		snippetBytes: 0,
		maxSnippetRefs: 100,
		maxSnippetBytes: 1_000_000,
		maxSnippetDepth: 16,
		scannedTags: 0,
		maxScannedTags: 2000
	};
}

export interface MdxComplexityState {
	error: string | null;
}

export interface MdxRenderContext {
	snippets: Record<string, string>;
	depth: number;
	stack: string[];
	budget: MdxBudget;
	complexityState?: MdxComplexityState;
	renderInner: (
		markdown: string,
		snippets: Record<string, string>,
		stack: string[],
		depth: number,
		budget: MdxBudget
	) => string;
}

const MAX_MDX_COMPONENT_DEPTH = 64;
const MAX_MDX_COMPONENT_TAGS = 20_000;

const RESERVED_SNIPPET_NAMES = new Set(['constructor', 'prototype', '__proto__']);

export interface MdxProcessResult {
	markdown: string;
	tokens: Map<string, string>;
	complexityError?: string;
}

const ALLOWED_TAGS = new Set([
	'Callout',
	'Steps',
	'Step',
	'Tabs',
	'Tab',
	'CodeGroup',
	'CardGroup',
	'Card',
	'Accordion',
	'AccordionItem',
	'Snippet'
]);

function escapeHtmlAttr(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function escapeText(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseAttributes(raw: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const re = /([A-Za-z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
	for (const match of raw.matchAll(re)) {
		const key = match[1]!.toLowerCase();
		const value = match[2] ?? match[3] ?? match[4] ?? '';
		if (
			key.startsWith('on') ||
			key === 'style' ||
			key === 'srcdoc' ||
			key === 'formaction' ||
			key === 'dangerouslysetinnerhtml'
		) {
			continue;
		}
		if (value.length <= 2000) attrs[key] = value;
	}
	return attrs;
}

interface ScannedTag {
	start: number;
	end: number;
	name: string;
	closing: boolean;
	selfClosing: boolean;
	attrsRaw: string;
	raw: string;
}

function isEscapedAt(text: string, index: number): boolean {
	let backslashes = 0;
	for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) {
		backslashes += 1;
	}
	return backslashes % 2 === 1;
}

/**
 * Linear quote-aware tag scanner. Returns the next cursor position so a
 * malformed `<` does not cause the caller to rescan the rest of the input.
 */
function scanTagLinear(
	text: string,
	index: number
): { tag: ScannedTag | null; resumeAt: number } {
	if (text[index] !== '<') return { tag: null, resumeAt: index + 1 };
	let cursor = index + 1;
	let closing = false;
	if (text[cursor] === '/') {
		closing = true;
		cursor += 1;
	}
	const first = text[cursor];
	if (!first || !/[A-Z]/.test(first)) return { tag: null, resumeAt: index + 1 };
	const nameStart = cursor;
	while (cursor < text.length && /[A-Za-z0-9]/.test(text[cursor]!)) cursor += 1;
	const name = text.slice(nameStart, cursor);
	let quote: string | null = null;
	const attrStart = cursor;
	while (cursor < text.length) {
		const ch = text[cursor]!;
		if (quote) {
			if (ch === quote) quote = null;
			cursor += 1;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			cursor += 1;
			continue;
		}
		if (ch === '<') {
			return { tag: null, resumeAt: cursor };
		}
		if (ch === '>') {
			const attrsRaw = text.slice(attrStart, cursor);
			const selfClosing = /\/\s*$/.test(attrsRaw) && !closing;
			return {
				tag: {
					start: index,
					end: cursor + 1,
					name,
					closing,
					selfClosing,
					attrsRaw: selfClosing ? attrsRaw.replace(/\/\s*$/, '') : attrsRaw,
					raw: text.slice(index, cursor + 1)
				},
				resumeAt: cursor + 1
			};
		}
		cursor += 1;
	}
	return { tag: null, resumeAt: text.length };
}

function collectTags(
	text: string,
	complexityState: MdxComplexityState
): { tags: ScannedTag[]; matches: Map<number, number> } {
	const tags: ScannedTag[] = [];
	const matches = new Map<number, number>();
	const stack: number[] = [];
	let cursor = 0;
	while (cursor < text.length) {
		const next = text.indexOf('<', cursor);
		if (next < 0) break;
		if (isEscapedAt(text, next)) {
			cursor = next + 1;
			continue;
		}
		const scanned = scanTagLinear(text, next);
		if (!scanned.tag) {
			cursor = Math.max(next + 1, scanned.resumeAt);
			continue;
		}
		const tag = scanned.tag;
		if (tags.length + 1 > MAX_MDX_COMPONENT_TAGS) {
			complexityState.error ??= `Markdown component usage exceeds ${MAX_MDX_COMPONENT_TAGS} tags`;
			return { tags, matches };
		}
		const tagIndex = tags.length;
		if (!tag.selfClosing) {
			if (tag.closing) {
				const openIndex = stack.length > 0 ? stack[stack.length - 1]! : -1;
				if (openIndex >= 0 && tags[openIndex]!.name === tag.name) {
					stack.pop();
					matches.set(openIndex, tagIndex);
				}
			} else {
				stack.push(tagIndex);
				if (stack.length > MAX_MDX_COMPONENT_DEPTH) {
					complexityState.error ??= `Markdown component nesting exceeds ${MAX_MDX_COMPONENT_DEPTH} levels`;
					return { tags, matches };
				}
			}
		}
		tags.push(tag);
		cursor = scanned.resumeAt;
	}
	return { tags, matches };
}

interface ProtectedRange {
	start: number;
	end: number;
}

function mergeProtectedRanges(ranges: ProtectedRange[]): ProtectedRange[] {
	const sorted = ranges
		.filter((range) => range.end > range.start)
		.sort((left, right) => left.start - right.start || left.end - right.end);
	const merged: ProtectedRange[] = [];
	for (const range of sorted) {
		const last = merged[merged.length - 1];
		if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
		else merged.push({ ...range });
	}
	return merged;
}

export interface MarkdownProtectedRange {
	start: number;
	end: number;
}

export function findMarkdownProtectedRanges(rawMarkdown: string): MarkdownProtectedRange[] {
	const length = rawMarkdown.length;
	const indentedRanges: ProtectedRange[] = [];
	let lineStart = 0;
	let previousBlank = true;
	let indentedActive = false;
	while (lineStart <= length) {
		const newline = rawMarkdown.indexOf('\n', lineStart);
		const lineEnd = newline < 0 ? length : newline;
		const lineEndWithNewline = newline < 0 ? length : newline + 1;
		let rawBlank = true;
		for (let index = lineStart; index < lineEnd; index += 1) {
			if (rawMarkdown[index] !== ' ' && rawMarkdown[index] !== '\t') {
				rawBlank = false;
				break;
			}
		}
		if (rawBlank) {
			previousBlank = true;
			if (newline < 0) break;
			lineStart = newline + 1;
			continue;
		}
		let columns = 0;
		let cursor = lineStart;
		while (cursor < lineEnd && (rawMarkdown[cursor] === ' ' || rawMarkdown[cursor] === '\t')) {
			columns += rawMarkdown[cursor] === '\t' ? 4 : 1;
			cursor += 1;
		}
		if (columns >= 4 && (previousBlank || indentedActive)) {
			indentedRanges.push({ start: lineStart, end: lineEndWithNewline });
			indentedActive = true;
			previousBlank = false;
		} else {
			indentedActive = false;
			previousBlank = false;
		}
		if (newline < 0) break;
		lineStart = newline + 1;
	}

	const extraRanges: ProtectedRange[] = [];
	let cursor = 0;
	let indentedIndex = 0;
	while (cursor < length) {
		while (
			indentedIndex < indentedRanges.length &&
			indentedRanges[indentedIndex]!.end <= cursor
		) {
			indentedIndex += 1;
		}
		const indented = indentedRanges[indentedIndex];
		if (indented && cursor >= indented.start && cursor < indented.end) {
			cursor = indented.end;
			continue;
		}
		if (rawMarkdown.startsWith('<!--', cursor)) {
			const close = rawMarkdown.indexOf('-->', cursor + 4);
			const end = close < 0 ? length : close + 3;
			extraRanges.push({ start: cursor, end });
			cursor = end;
			continue;
		}
		const ch = rawMarkdown[cursor];
		if (ch === '`' || ch === '~') {
			let runEnd = cursor + 1;
			while (runEnd < length && rawMarkdown[runEnd] === ch) runEnd += 1;
			const runLength = runEnd - cursor;
			if (runLength >= 3) {
				let search = runEnd;
				let closeStart = -1;
				let closeEnd = -1;
				while (search < length) {
					const found = rawMarkdown.indexOf(ch, search);
					if (found < 0) break;
					let end = found;
					while (end < length && rawMarkdown[end] === ch) end += 1;
					if (end - found >= runLength) {
						closeStart = found;
						closeEnd = end;
						break;
					}
					search = end;
				}
				if (closeStart >= 0) {
					extraRanges.push({ start: cursor, end: closeEnd });
					cursor = closeEnd;
				} else {
					extraRanges.push({ start: cursor, end: length });
					cursor = length;
				}
				continue;
			}
			if (ch === '`') {
				const run = rawMarkdown.slice(cursor, runEnd);
				const close = rawMarkdown.indexOf(run, runEnd);
				if (close >= 0) {
					const end = close + runLength;
					extraRanges.push({ start: cursor, end });
					cursor = end;
					continue;
				}
			}
			cursor = runEnd;
			continue;
		}
		cursor += 1;
	}

	return mergeProtectedRanges([...indentedRanges, ...extraRanges]);
}

/**
 * Find code/comment regions that MDX preprocessing must leave untouched.
 * Linear scan; ranges are merged before splitting into process/skip chunks.
 */
function splitProtectedMdxContent(
	rawMarkdown: string
): Array<{ process: boolean; text: string }> {
	const ranges = findMarkdownProtectedRanges(rawMarkdown);
	const parts: Array<{ process: boolean; text: string }> = [];
	let last = 0;
	for (const range of ranges) {
		if (range.start > last) {
			parts.push({ process: true, text: rawMarkdown.slice(last, range.start) });
		}
		parts.push({ process: false, text: rawMarkdown.slice(range.start, range.end) });
		last = range.end;
	}
	if (last < rawMarkdown.length) {
		parts.push({ process: true, text: rawMarkdown.slice(last) });
	}
	return parts;
}

function isSafeHref(raw: string): boolean {
	const href = raw.trim();
	if (!href || /[\u0000-\u001f\u007f\\]/.test(href)) return false;
	if (href.startsWith('#')) return true;
	if (href.startsWith('/') && !href.startsWith('//')) return true;
	if (/^https?:\/\//i.test(href)) {
		try {
			const url = new URL(href);
			return url.protocol === 'http:' || url.protocol === 'https:';
		} catch {
			return false;
		}
	}
	return !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href);
}

function sanitizeCalloutType(raw: string | undefined): string {
	const value = (raw ?? 'info').trim().toLowerCase();
	return ['info', 'note', 'tip', 'success', 'warning', 'danger'].includes(value)
		? value
		: 'info';
}

export function processMdxComponents(rawMarkdown: string, initial: MdxRenderContext): MdxProcessResult {
	const tokens = new Map<string, string>();
	const makePlaceholder = (html: string): string => {
		const key = `mdx${randomUUID().replaceAll('-', '')}`;
		tokens.set(key, html);
		return `\n\n<div data-mdx-placeholder="${key}"></div>\n\n`;
	};

	const complexityState: MdxComplexityState = initial.complexityState ?? { error: null };
	const context: MdxRenderContext = { ...initial, complexityState };

	const renderSnippet = (nameRaw: string): string => {
		const name = nameRaw.trim();
		if (
			!name ||
			!/^[A-Za-z0-9_\-/]+$/.test(name) ||
			RESERVED_SNIPPET_NAMES.has(name.toLowerCase())
		) {
			return makePlaceholder(`<div class="mdx-snippet-missing">Missing snippet</div>`);
		}
		if (context.depth >= context.budget.maxSnippetDepth || context.stack.includes(name)) {
			return makePlaceholder(
				`<div class="mdx-snippet-missing">Snippet cycle: ${escapeText(name)}</div>`
			);
		}
		if (!Object.hasOwn(context.snippets, name)) {
			return makePlaceholder(
				`<div class="mdx-snippet-missing">Missing snippet: ${escapeText(name)}</div>`
			);
		}
		const content = context.snippets[name];
		if (typeof content !== 'string') {
			return makePlaceholder(
				`<div class="mdx-snippet-missing">Missing snippet: ${escapeText(name)}</div>`
			);
		}
		const bytes = Buffer.byteLength(content, 'utf8');
		if (
			context.budget.snippetRefs >= context.budget.maxSnippetRefs ||
			context.budget.snippetBytes + bytes > context.budget.maxSnippetBytes
		) {
			return makePlaceholder(
				'<div class="mdx-snippet-missing">Snippet expansion limit reached</div>'
			);
		}
		context.budget.snippetRefs += 1;
		context.budget.snippetBytes += bytes;
		const stack = [...context.stack, name];
		const html = context.renderInner(
			content,
			context.snippets,
			stack,
			context.depth + 1,
			context.budget
		);
		return makePlaceholder(html);
	};

	const renderComponent = (
		tag: ScannedTag,
		innerMarkdown: string | null
	): string => {
		const attrs = parseAttributes(tag.attrsRaw);
		const innerHtml =
			innerMarkdown === null
				? ''
				: context.renderInner(
						innerMarkdown,
						context.snippets,
						context.stack,
						context.depth,
						context.budget
					);
		const title = attrs.title ?? attrs.label ?? '';
		const icon = attrs.icon ?? '';

		if (tag.name === 'Snippet') {
			const name = attrs.name ?? attrs.snippet ?? attrs.src ?? '';
			if (!name) return makePlaceholder('<div class="mdx-snippet-missing">Missing snippet</div>');
			return renderSnippet(name);
		}

		try {
			switch (tag.name) {
				case 'Callout': {
					const type = sanitizeCalloutType(attrs.type ?? attrs.variant);
					const parts = [`<div class="mdx-callout mdx-callout-${type}" role="note">`];
					if (title || icon) {
						parts.push(
							`<div class="mdx-callout-title">${icon ? `<span class="mdx-callout-icon">${escapeText(icon)}</span>` : ''}${escapeText(title)}</div>`
						);
					}
					parts.push(`<div class="mdx-callout-body">${innerHtml}</div></div>`);
					return makePlaceholder(parts.join(''));
				}
				case 'Steps':
					return makePlaceholder(`<div class="mdx-steps">${innerHtml}</div>`);
				case 'Step': {
					const heading = title ? `<div class="mdx-step-title">${escapeText(title)}</div>` : '';
					return makePlaceholder(`<div class="mdx-step">${heading}${innerHtml}</div>`);
				}
				case 'Tabs': {
					const labels = (attrs.labels ?? attrs.tabs ?? '')
						.split(',')
						.map((item) => item.trim())
						.filter(Boolean);
					const nav =
						labels.length > 0
							? `<div class="mdx-tabs-labels">${labels
									.map((label) => `<span class="mdx-tab-label">${escapeText(label)}</span>`)
									.join('')}</div>`
							: '';
					return makePlaceholder(`<div class="mdx-tabs">${nav}${innerHtml}</div>`);
				}
				case 'Tab': {
					const label = title || 'Tab';
					return makePlaceholder(
						`<div class="mdx-tab"><div class="mdx-tab-label">${escapeText(label)}</div><div class="mdx-tab-content">${innerHtml}</div></div>`
					);
				}
				case 'CodeGroup': {
					const heading = title ? `<div class="mdx-code-group-title">${escapeText(title)}</div>` : '';
					return makePlaceholder(`<div class="mdx-code-group">${heading}${innerHtml}</div>`);
				}
				case 'CardGroup':
					return makePlaceholder(`<div class="mdx-card-group">${innerHtml}</div>`);
				case 'Card': {
					const hrefRaw = attrs.href ?? attrs.url ?? '';
					const href = hrefRaw && isSafeHref(hrefRaw) ? hrefRaw.trim() : '';
					const head = [
						icon ? `<span class="mdx-card-icon">${escapeText(icon)}</span>` : '',
						title ? `<div class="mdx-card-title">${escapeText(title)}</div>` : ''
					].join('');
					const body = innerHtml;
					const content = `${head}${body ? `<div class="mdx-card-body">${body}</div>` : ''}`;
					if (href) {
						const external = /^https?:\/\//i.test(href);
						return makePlaceholder(
							`<a class="mdx-card" href="${escapeHtmlAttr(href)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${content}</a>`
						);
					}
					return makePlaceholder(`<div class="mdx-card">${content}</div>`);
				}
				case 'Accordion':
				case 'AccordionItem': {
					const summary = title || attrs.summary || 'Details';
					const open = /\bopen\b/i.test(attrs.open ?? '') || attrs.open === 'true';
					return makePlaceholder(
						`<details class="mdx-accordion"${open ? ' open' : ''}><summary>${escapeText(summary)}</summary><div class="mdx-accordion-body">${innerHtml}</div></details>`
					);
				}
				default:
					return makePlaceholder(escapeText(tag.raw));
			}
		} catch {
			return makePlaceholder(escapeText(tag.raw));
		}
	};

	const processText = (text: string): string => {
		if (complexityState.error) return escapeText(text);
		// Inline snippet placeholders: {{snippet:name}}
		let prepared = text.replace(/\{\{\s*snippet\s*:\s*([A-Za-z0-9_\-/]+)\s*\}\}/gi, (_m, name: string) => renderSnippet(name));
		const collected = collectTags(prepared, complexityState);
		if (complexityState.error) return escapeText(prepared);
		const { tags, matches } = collected;
		let output = '';
		let cursor = 0;
		let tagIndex = 0;
		while (cursor < prepared.length) {
			while (tagIndex < tags.length && tags[tagIndex]!.start < cursor) tagIndex += 1;
			const tag = tags[tagIndex];
			if (!tag) {
				output += prepared.slice(cursor);
				break;
			}
			output += prepared.slice(cursor, tag.start);
			context.budget.scannedTags += 1;
			if (context.budget.scannedTags > context.budget.maxScannedTags) {
				output += escapeText(prepared.slice(tag.start));
				break;
			}
			if (tag.name === 'Snippet' && !tag.closing) {
				output += renderComponent(tag, null);
				cursor = tag.end;
				tagIndex += 1;
				continue;
			}
			if (tag.closing) {
				output += escapeText(tag.raw);
				cursor = tag.end;
				tagIndex += 1;
				continue;
			}
			if (!ALLOWED_TAGS.has(tag.name)) {
				// Unknown MDX/JSX component: fall back to literal text.
				output += escapeText(tag.raw);
				cursor = tag.end;
				tagIndex += 1;
				continue;
			}
			if (tag.selfClosing) {
				output += renderComponent(tag, '');
				cursor = tag.end;
				tagIndex += 1;
				continue;
			}
			const closingIndex = matches.get(tagIndex);
			if (closingIndex === undefined) {
				output += escapeText(tag.raw);
				cursor = tag.end;
				tagIndex += 1;
				continue;
			}
			const closeTag = tags[closingIndex]!;
			const inner = prepared.slice(tag.end, closeTag.start);
			output += renderComponent(tag, inner);
			cursor = closeTag.end;
			tagIndex = closingIndex + 1;
		}
		return output;
	};

	const parts = splitProtectedMdxContent(rawMarkdown);
	const rendered = parts
		.map((part) => (part.process ? processText(part.text) : part.text))
		.join('');
	return {
		markdown: rendered,
		tokens,
		...(complexityState.error ? { complexityError: complexityState.error } : {})
	};
}
