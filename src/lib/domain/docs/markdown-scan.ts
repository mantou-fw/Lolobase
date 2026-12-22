import katex from 'katex';
import { marked, Marked, Renderer } from 'marked';
import { rewriteWikiLinksToMarkdown } from '../page/page-links.js';
import { slugifyTitle } from '../page/page-path.js';
import { getHtmlAttribute, maskHtmlCommentsInChars, scanHtmlStartTags } from './html-scan.js';
import {
	createMdxBudget,
	processMdxComponents,
	type MdxBudget
} from '../../server/services/markdown-components.js';

export interface ScannedMarkdownHeading {
	depth: number;
	text: string;
	id: string;
}

const CODE_FENCE_OR_INLINE_RE = /(```[\s\S]*?```|`[^`\n]+`)/g;
const DISPLAY_MATH_RE = /\$\$([\s\S]+?)\$\$/g;
const INLINE_MATH_RE = /(?<!\\)\$([^\n$]+?)(?<!\\)\$/g;
const ALLOWED_MDX_TAG_NAMES =
	'Callout|Steps|Step|Tabs|Tab|CodeGroup|CardGroup|Card|Accordion|AccordionItem|Snippet';
const ALLOWED_MDX_TAG_RE = new RegExp(
	`<\\/?(?:${ALLOWED_MDX_TAG_NAMES})\\b(?:[^>"']|"[^"]*"|'[^']*')*>`,
	'g'
);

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
 * so heading IDs/anchors match rendered output. The MDX budget, depth and
 * stack are threaded through nested component renders exactly like the
 * renderer so >2000-tag documents stay aligned.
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
	const renderHtml = (
		rawMarkdown: string,
		snippets: Record<string, string>,
		stack: string[],
		depth: number,
		budget: MdxBudget
	): string => {
		const withLinks = rewriteWikiLinksToMarkdown(rawMarkdown, '');
		const withMath = preprocessInlineMath(withLinks);
		const processed = processMdxComponents(withMath, {
			snippets,
			depth,
			stack,
			budget,
			renderInner: (innerMarkdown, innerSnippets, innerStack, innerDepth, innerBudget) =>
				renderHtml(innerMarkdown, innerSnippets, innerStack, innerDepth, innerBudget)
		});
		const rawHtml = markedInstance.parse(processed.markdown) as string;
		return rawHtml.replace(
			/<div\s+data-mdx-placeholder="([^"]+)"\s*><\/div>/g,
			(full, key: string) => processed.tokens.get(key) ?? full
		);
	};
	renderHtml(markdown, {}, [], 0, createMdxBudget());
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
	block?: boolean;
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

interface LocatedRaw {
	map: SourceMap;
	endIndex: number;
}

/**
 * Locate a token raw within its parent text. Exact matches are preferred;
 * marked dedents child block tokens inside list items/blockquotes, so fall
 * back to a line-aware match that tolerates leading indentation/prefixes and
 * maps each raw line's content back onto its original source line.
 */
function locateRaw(
	text: string,
	raw: string,
	cursor: number,
	baseMap: SourceMap
): LocatedRaw | null {
	const exact = text.indexOf(raw, cursor);
	if (exact >= 0) {
		return {
			map: (innerIndex) => baseMap(exact + innerIndex),
			endIndex: exact + raw.length
		};
	}
	if (!raw.trim()) return null;
	const rawLines = raw.split('\n');
	const textLines = text.split('\n');
	const textLineStarts: number[] = [];
	let offset = 0;
	for (const line of textLines) {
		textLineStarts.push(offset);
		offset += line.length + 1;
	}
	let cursorLine = 0;
	while (
		cursorLine + 1 < textLineStarts.length &&
		textLineStarts[cursorLine + 1]! <= cursor
	) {
		cursorLine += 1;
	}
	for (
		let startLine = cursorLine;
		startLine + rawLines.length <= textLines.length;
		startLine += 1
	) {
		let matches = true;
		for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex += 1) {
			const rawTrim = rawLines[lineIndex]!.trim();
			const textTrim = textLines[startLine + lineIndex]!.trim();
			if (textTrim === rawTrim) continue;
			if (lineIndex === 0 && rawTrim && textTrim.endsWith(rawTrim)) continue;
			matches = false;
			break;
		}
		if (!matches) continue;
		const mapping = new Array<number | undefined>(raw.length).fill(undefined);
		let rawLineStart = 0;
		for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex += 1) {
			const rawLine = rawLines[lineIndex]!;
			const textLine = textLines[startLine + lineIndex]!;
			const rawTrimStart = rawLine.trimStart();
			if (rawTrimStart) {
				const rawLeading = rawLine.length - rawTrimStart.length;
				const contentStart = textLine.indexOf(rawTrimStart);
				if (contentStart >= 0) {
					const contentLength = Math.min(
						rawTrimStart.length,
						textLine.length - contentStart
					);
					const textLineStart = textLineStarts[startLine + lineIndex]!;
					for (let index = 0; index < contentLength; index += 1) {
						mapping[rawLineStart + rawLeading + index] = baseMap(
							textLineStart + contentStart + index
						);
					}
				}
			}
			rawLineStart += rawLine.length + 1;
		}
		const lastLineIndex = startLine + rawLines.length - 1;
		return {
			map: (index) => mapping[index],
			endIndex: textLineStarts[lastLineIndex]! + textLines[lastLineIndex]!.length
		};
	}
	return null;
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

function alignBlockquoteMap(
	strippedText: string,
	targetText: string,
	map: SourceMap
): SourceMap | null {
	if (strippedText === targetText) return map;
	if (strippedText.startsWith(targetText)) {
		return (index) => map(index);
	}
	if (strippedText.replace(/\n+$/, '') === targetText.replace(/\n+$/, '')) {
		return (index) => map(index);
	}
	return null;
}

function replaceWithSpacesPreservingLines(source: string, pattern: RegExp): string {
	const chars = source.split('');
	for (const match of source.matchAll(pattern)) {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		for (let index = start; index < end; index += 1) {
			if (chars[index] !== '\n') chars[index] = ' ';
		}
	}
	return chars.join('');
}

function markLineRange(
	mark: Uint8Array,
	source: string,
	start: number,
	end: number
): void {
	for (let index = start; index < end; index += 1) {
		if (source[index] !== '\n') mark[index] = 1;
	}
}

/**
 * Mask code-like regions inside an HTML/MDX raw token. Allowed MDX component
 * tags are replaced by spaces (preserving positions) and the inner Markdown
 * is lexed again so fenced/indented/inline code inside components is masked
 * consistently with the renderer. Non-MDX HTML also masks comments and
 * block-level <pre>/<code> blocks without masking inline HTML where marked
 * still parses Markdown links.
 */
function maskHtmlRawToken(
	raw: string,
	tokenMap: SourceMap,
	chars: string[],
	blockToken: boolean
): void {
	ALLOWED_MDX_TAG_RE.lastIndex = 0;
	const mark = new Uint8Array(raw.length);
	const maskPattern = (pattern: RegExp) => {
		for (const match of raw.matchAll(pattern)) {
			const start = match.index ?? 0;
			markLineRange(mark, raw, start, start + match[0].length);
		}
	};
	maskPattern(/<!--[\s\S]*?(?:-->|$)/g);
	const hasMdxTags = ALLOWED_MDX_TAG_RE.test(raw);
	ALLOWED_MDX_TAG_RE.lastIndex = 0;
	if (hasMdxTags) {
		const stripped = replaceWithSpacesPreservingLines(raw, ALLOWED_MDX_TAG_RE);
		ALLOWED_MDX_TAG_RE.lastIndex = 0;
		try {
			const tokens = marked.lexer(stripped) as unknown as MarkdownToken[];
			maskTokens(tokens, stripped, tokenMap, chars);
		} catch {
			// If re-lexing a malformed component fragment fails, keep the safe
			// base comment mask and let the outer validation surface the error.
		}
	} else if (blockToken) {
		maskPattern(/<pre\b[^>]*>[\s\S]*?<\/pre\s*>|<code\b[^>]*>[\s\S]*?<\/code\s*>/gi);
	}
	for (let index = 0; index < mark.length; index += 1) {
		if (!mark[index]) continue;
		const original = tokenMap(index);
		if (original === undefined) continue;
		if (chars[original] !== '\n') chars[original] = ' ';
	}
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
		const located = locateRaw(text, raw, cursor, baseMap);
		if (!located) continue;
		const tokenMap = located.map;
		if (token.type === 'code' || token.type === 'codespan') {
			maskMappedRange(chars, tokenMap, 0, raw.length);
		} else if (token.type === 'html') {
			maskHtmlRawToken(raw, tokenMap, chars, token.block === true);
		} else if (token.type === 'blockquote' && typeof token.text === 'string') {
			const stripped = stripBlockquotePrefixesForMap(raw, tokenMap);
			const aligned = alignBlockquoteMap(stripped.text, token.text, stripped.map);
			if (aligned) {
				maskTokens(token.tokens ?? [], token.text, aligned, chars);
			}
		} else if (token.type === 'list' && Array.isArray(token.items)) {
			let itemCursor = 0;
			for (const item of token.items) {
				const itemRaw = typeof item.raw === 'string' ? item.raw : '';
				if (!itemRaw) continue;
				const itemLocated = locateRaw(raw, itemRaw, itemCursor, tokenMap);
				if (!itemLocated) continue;
				maskTokens(item.tokens ?? [], itemRaw, itemLocated.map, chars);
				itemCursor = itemLocated.endIndex;
			}
		} else if (Array.isArray(token.tokens) && token.tokens.length > 0) {
			maskTokens(token.tokens, raw, tokenMap, chars);
		}
		cursor = located.endIndex;
	}
}

/**
 * Replace Markdown code regions (marked code/codespan tokens, fenced code
 * including nested/list/blockquote fences, indented code blocks, MDX/HTML
 * code blocks, inline HTML blocks and inline code spans) with spaces while
 * preserving line breaks and character positions for link/reference scanning.
 */
export function maskMarkdownCode(markdown: string): string {
	const source = markdown.replace(/\r\n/g, '\n');
	const chars = source.split('');
	maskHtmlCommentsInChars(source, chars);
	const tokens = marked.lexer(source) as unknown as MarkdownToken[];
	maskTokens(tokens, source, (index) => index, chars);
	return chars.join('');
}

/** Collect explicit HTML heading ids (`<h2 id="custom">...</h2>`) outside code. */
export function extractExplicitHeadingIds(markdown: string): string[] {
	const masked = maskMarkdownCode(markdown);
	const ids: string[] = [];
	for (const tag of scanHtmlStartTags(masked)) {
		if (!/^h[1-6]$/.test(tag.name)) continue;
		const id = (getHtmlAttribute(tag, 'id') ?? '').trim();
		if (id) ids.push(id);
	}
	return ids;
}
