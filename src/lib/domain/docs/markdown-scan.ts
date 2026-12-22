import katex from 'katex';
import { marked, Marked, Renderer } from 'marked';
import { rewriteWikiLinksToMarkdown } from '../page/page-links.js';
import { slugifyTitle } from '../page/page-path.js';
import {
	createMdxBudget,
	processMdxComponents
} from '../../server/services/markdown-components.js';

export interface ScannedMarkdownHeading {
	depth: number;
	text: string;
	id: string;
}

const CODE_FENCE_OR_INLINE_RE = /(```[\s\S]*?```|`[^`\n]+`)/g;
const DISPLAY_MATH_RE = /\$\$([\s\S]+?)\$\$/g;
const INLINE_MATH_RE = /(?<!\\)\$([^\n$]+?)(?<!\\)\$/g;

function stripInlineTags(html: string): string {
	return html.replace(/<[^>]+>/g, '').trim();
}

function renderKatexHtml(expression: string, displayMode: boolean): string {
	return katex.renderToString(expression.trim(), {
		displayMode,
		throwOnError: false,
		strict: false,
		output: 'html'
	});
}

function preprocessInlineMath(markdown: string): string {
	const parts = markdown.split(CODE_FENCE_OR_INLINE_RE);
	return parts
		.map((part, index) => {
			if (index % 2 === 1) return part;
			return part
				.replace(DISPLAY_MATH_RE, (_, expr: string) => {
					return `\n<div class="wiki-katex-display my-4 overflow-x-auto">${renderKatexHtml(expr, true)}</div>\n`;
				})
				.replace(INLINE_MATH_RE, (_, expr: string) => {
					if (/^\s|\s$/.test(expr)) return `$${expr}$`;
					return `<span class="wiki-katex-inline">${renderKatexHtml(expr, false)}</span>`;
				});
		})
		.join('');
}

/**
 * Scan headings with the same marked parser, preprocessing (wiki links, math,
 * MDX components) and renderer heading slug logic used by markdown.service.ts
 * so heading IDs/anchors match rendered output.
 */
export function scanMarkdownHeadings(markdown: string): ScannedMarkdownHeading[] {
	const headings: ScannedMarkdownHeading[] = [];
	const counts = new Map<string, number>();
	const renderer = new Renderer();
	renderer.heading = function ({ tokens, depth }) {
		const renderedInline = this.parser.parseInline(tokens);
		const plainText = stripInlineTags(renderedInline);
		const base = slugifyTitle(plainText) || 'section';
		const seen = counts.get(base) ?? 0;
		counts.set(base, seen + 1);
		const id = seen === 0 ? base : `${base}-${seen}`;
		headings.push({ depth, text: plainText, id });
		return `<h${depth} id="${id}">${renderedInline}</h${depth}>\n`;
	};
	const markedInstance = new Marked({ gfm: true, breaks: false, renderer });
	const renderHtml = (rawMarkdown: string): string => {
		const withLinks = rewriteWikiLinksToMarkdown(rawMarkdown, '');
		const withMath = preprocessInlineMath(withLinks);
		const processed = processMdxComponents(withMath, {
			snippets: {},
			depth: 0,
			stack: [],
			budget: createMdxBudget(),
			renderInner: (innerMarkdown) => renderHtml(innerMarkdown)
		});
		const rawHtml = markedInstance.parse(processed.markdown) as string;
		return rawHtml.replace(
			/<div\s+data-mdx-placeholder="([^"]+)"\s*><\/div>/g,
			(full, key: string) => processed.tokens.get(key) ?? full
		);
	};
	renderHtml(markdown);
	return headings;
}

export function firstMarkdownHeadingTitle(markdown: string): string {
	return (
		scanMarkdownHeadings(markdown).find((heading) => heading.depth === 1)?.text ?? ''
	);
}

interface MarkdownToken {
	type?: string;
	raw?: string;
	text?: string;
	tokens?: MarkdownToken[];
	items?: MarkdownToken[];
}

type SourceMap = (index: number) => number | undefined;

function maskMappedRange(
	chars: string[],
	map: SourceMap,
	start: number,
	end: number
): void {
	for (let index = start; index < end; index += 1) {
		const original = map(index);
		if (original === undefined) continue;
		if (chars[original] !== '\n') chars[original] = ' ';
	}
}

function stripBlockquotePrefixesForMap(
	raw: string,
	baseMap: SourceMap
): { text: string; map: SourceMap } {
	const lines = raw.split('\n');
	let inner = '';
	const mapping: number[] = [];
	let offset = 0;
	for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
		const line = lines[lineIndex]!;
		const match = /^ {0,3}> ?/.exec(line);
		const contentStart = match ? match[0].length : 0;
		for (let cursor = contentStart; cursor < line.length; cursor += 1) {
			inner += line[cursor]!;
			const mapped = baseMap(offset + cursor);
			if (mapped !== undefined) mapping.push(mapped);
		}
		if (lineIndex < lines.length - 1) {
			inner += '\n';
			const mapped = baseMap(offset + line.length);
			if (mapped !== undefined) mapping.push(mapped);
		}
		offset += line.length + 1;
	}
	return {
		text: inner,
		map: (index) => mapping[index]
	};
}

function maskTokens(
	tokens: MarkdownToken[],
	text: string,
	baseMap: SourceMap,
	chars: string[]
): void {
	let cursor = 0;
	for (const token of tokens) {
		const raw = typeof token.raw === 'string' ? token.raw : '';
		if (!raw) continue;
		let index = text.indexOf(raw, cursor);
		if (index < 0) {
			// Marked normalizes indentation in a few child token raws (e.g.
			// list-item continuations). Code tokens still contain their literal
			// source substring; skip non-matching structural tokens.
			continue;
		}
		const end = index + raw.length;
		const tokenMap: SourceMap = (innerIndex) => baseMap(index + innerIndex);
		if (token.type === 'code' || token.type === 'codespan') {
			maskMappedRange(chars, tokenMap, 0, raw.length);
		} else if (token.type === 'html') {
			const htmlCodeRe = /<pre\b[^>]*>[\s\S]*?<\/pre\s*>|<code\b[^>]*>[\s\S]*?<\/code\s*>/gi;
			for (const match of raw.matchAll(htmlCodeRe)) {
				const start = match.index ?? 0;
				maskMappedRange(chars, tokenMap, start, start + match[0].length);
			}
		} else if (token.type === 'blockquote' && typeof token.text === 'string') {
			const stripped = stripBlockquotePrefixesForMap(raw, tokenMap);
			if (stripped.text === token.text) {
				maskTokens(token.tokens ?? [], token.text, stripped.map, chars);
			}
		} else if (token.type === 'list' && Array.isArray(token.items)) {
			let itemCursor = 0;
			for (const item of token.items) {
				const itemRaw = typeof item.raw === 'string' ? item.raw : '';
				if (!itemRaw) continue;
				const itemIndex = raw.indexOf(itemRaw, itemCursor);
				if (itemIndex < 0) continue;
				const itemMap: SourceMap = (innerIndex) => tokenMap(itemIndex + innerIndex);
				maskTokens(item.tokens ?? [], itemRaw, itemMap, chars);
				itemCursor = itemIndex + itemRaw.length;
			}
		} else if (Array.isArray(token.tokens) && token.tokens.length > 0) {
			maskTokens(token.tokens, raw, tokenMap, chars);
		}
		cursor = end;
	}
}

/**
 * Replace Markdown code regions (real marked code/codespan tokens, fenced code
 * including nested/blockquote fences, indented code blocks, inline HTML
 * <pre>/<code>, and inline code spans) with spaces while preserving line
 * breaks and character positions for link/reference scanning.
 */
export function maskMarkdownCode(markdown: string): string {
	const source = markdown.replace(/\r\n/g, '\n');
	const chars = source.split('');
	const tokens = marked.lexer(source) as unknown as MarkdownToken[];
	maskTokens(tokens, source, (index) => index, chars);
	return chars.join('');
}

/** Collect explicit HTML heading ids (`<h2 id="custom">...</h2>`) outside code. */
export function extractExplicitHeadingIds(markdown: string): string[] {
	const masked = maskMarkdownCode(markdown);
	const ids: string[] = [];
	const headingTagRe = /<h[1-6]\b([^>]*)>/gi;
	for (const tagMatch of masked.matchAll(headingTagRe)) {
		const attrs = tagMatch[1] ?? '';
		const idMatch = /(?:^|\s)id\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
		const id = (idMatch?.[1] ?? idMatch?.[2] ?? idMatch?.[3] ?? '').trim();
		if (id) ids.push(id);
	}
	return ids;
}
