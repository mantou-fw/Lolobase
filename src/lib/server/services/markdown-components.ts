import { randomUUID } from 'node:crypto';
import {
	analyzeMarkdownProtected,
	type MarkdownProtectedRange
} from './markdown-ast.js';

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
	/** Precomputed AST protected ranges (used when math preprocessing shifted the source). */
	protectedRanges?: readonly MarkdownProtectedRange[];
	renderInner: (
		markdown: string,
		snippets: Record<string, string>,
		stack: string[],
		depth: number,
		budget: MdxBudget
	) => string;
	/** Optional pipeline hook collecting safe component link targets (e.g. Card href). */
	linkCollector?: (href: string) => void;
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
	let componentTagCount = 0;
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
		const tagIndex = tags.length;
		if (ALLOWED_TAGS.has(tag.name)) {
			componentTagCount += 1;
			if (componentTagCount > MAX_MDX_COMPONENT_TAGS) {
				complexityState.error ??= `Markdown component usage exceeds ${MAX_MDX_COMPONENT_TAGS} tags`;
				return { tags, matches };
			}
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
		}
		tags.push(tag);
		cursor = scanned.resumeAt;
	}
	return { tags, matches };
}

export type { MarkdownProtectedRange };

export function findMarkdownProtectedRanges(rawMarkdown: string): MarkdownProtectedRange[] {
	return analyzeMarkdownProtected(rawMarkdown).ranges;
}

const MDX_SNIPPET_RE = /\{\{\s*snippet\s*:\s*([A-Za-z0-9_\-/]+)\s*\}\}/gi;

function replaceSnippetsWithRanges(
	rawMarkdown: string,
	ranges: readonly MarkdownProtectedRange[],
	renderSnippet: (name: string) => string
): { markdown: string; protectedRanges: MarkdownProtectedRange[] } {
	const replaceSegment = (segment: string): string =>
		segment.replace(MDX_SNIPPET_RE, (_match, name: string) => renderSnippet(name));
	if (ranges.length === 0) {
		return { markdown: replaceSegment(rawMarkdown), protectedRanges: [] };
	}
	let output = '';
	let cursor = 0;
	const mapped: MarkdownProtectedRange[] = [];
	for (const range of ranges) {
		const start = Math.max(cursor, Math.min(rawMarkdown.length, range.start));
		const end = Math.max(start, Math.min(rawMarkdown.length, range.end));
		if (start > cursor) output += replaceSegment(rawMarkdown.slice(cursor, start));
		if (end > start) {
			const mappedStart = output.length;
			output += rawMarkdown.slice(start, end);
			mapped.push({ start: mappedStart, end: output.length });
			cursor = end;
		}
	}
	if (cursor < rawMarkdown.length) output += replaceSegment(rawMarkdown.slice(cursor));
	return { markdown: output, protectedRanges: mapped };
}

function maskProtectedRanges(
	markdown: string,
	ranges: readonly MarkdownProtectedRange[]
): string {
	if (ranges.length === 0) return markdown;
	let output = '';
	let cursor = 0;
	for (const range of ranges) {
		const start = Math.max(cursor, Math.min(markdown.length, range.start));
		const end = Math.max(start, Math.min(markdown.length, range.end));
		if (start > cursor) output += markdown.slice(cursor, start);
		output += markdown.slice(start, end).replace(/[^\r\n]/g, ' ');
		cursor = end;
	}
	if (cursor < markdown.length) output += markdown.slice(cursor);
	return output;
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
					// Tab panels carry their own labels; the static label strip is only a
					// no-JS fallback for label-only Tabs without <Tab> children.
					const hasTabChildren = innerHtml.includes('class="mdx-tab"');
					const nav =
						labels.length > 0 && !hasTabChildren
							? `<div class="mdx-tabs-labels">${labels
									.map((label) => `<span class="mdx-tab-label">${escapeText(label)}</span>`)
									.join('')}</div>`
							: '';
					return makePlaceholder(
						`<div class="mdx-tabs" data-mdx-tabs="true">${nav}${innerHtml}</div>`
					);
				}
				case 'Tab': {
					const label = title || 'Tab';
					return makePlaceholder(
						`<div class="mdx-tab" role="tabpanel" data-mdx-tab-label="${escapeHtmlAttr(label)}"><div class="mdx-tab-label">${escapeText(label)}</div><div class="mdx-tab-content">${innerHtml}</div></div>`
					);
				}
				case 'CodeGroup': {
					const heading = title ? `<div class="mdx-code-group-title">${escapeText(title)}</div>` : '';
					return makePlaceholder(
						`<div class="mdx-code-group" data-mdx-code-group="true"${title ? ` data-mdx-code-group-title="${escapeHtmlAttr(title)}"` : ''}>${heading}${innerHtml}</div>`
					);
				}
				case 'CardGroup':
					return makePlaceholder(`<div class="mdx-card-group">${innerHtml}</div>`);
				case 'Card': {
					const hrefRaw = attrs.href ?? attrs.url ?? '';
					const href = hrefRaw && isSafeHref(hrefRaw) ? hrefRaw.trim() : '';
					if (href) context.linkCollector?.(href);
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

	const processMarkdown = (): string => {
		if (complexityState.error) return escapeText(rawMarkdown);
		let protectedRanges: readonly MarkdownProtectedRange[];
		if (initial.protectedRanges) {
			protectedRanges = initial.protectedRanges;
		} else {
			const protectedInfo = analyzeMarkdownProtected(rawMarkdown);
			if (protectedInfo.error) {
				complexityState.error ??= protectedInfo.error;
				return escapeText(rawMarkdown);
			}
			protectedRanges = protectedInfo.ranges;
		}
		const snippetResult = replaceSnippetsWithRanges(
			rawMarkdown,
			protectedRanges,
			renderSnippet
		);
		const prepared = snippetResult.markdown;
		const masked = maskProtectedRanges(prepared, snippetResult.protectedRanges);
		const collected = collectTags(masked, complexityState);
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

	const rendered = processMarkdown();
	return {
		markdown: rendered,
		tokens,
		...(complexityState.error ? { complexityError: complexityState.error } : {})
	};
}
