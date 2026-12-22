import { Parser } from 'htmlparser2';
import { fromMarkdown } from 'mdast-util-from-markdown';

export interface MarkdownAstPoint {
	line: number;
	column: number;
	offset: number;
}

export interface MarkdownAstPosition {
	start: MarkdownAstPoint;
	end: MarkdownAstPoint;
}

export interface MarkdownAstNode {
	type: string;
	position?: MarkdownAstPosition;
	children?: MarkdownAstNode[];
	value?: string;
	url?: string;
	title?: string | null;
	depth?: number;
	identifier?: string;
	label?: string;
	lang?: string | null;
	alt?: string | null;
}

export interface MarkdownProtectedRange {
	start: number;
	end: number;
}

export interface MarkdownAstSuccess {
	ok: true;
	root: MarkdownAstNode;
}

export interface MarkdownAstFailure {
	ok: false;
	error: string;
}

export type MarkdownAstResult = MarkdownAstSuccess | MarkdownAstFailure;

export const MAX_MARKDOWN_AST_CHARS = 2_000_000;
export const MAX_MARKDOWN_AST_NODES = 50_000;
export const MAX_MARKDOWN_CONTAINER_DEPTH = 64;
export const MAX_REPEATED_MARKDOWN_MARKERS = 64;

const VOID_HTML_TAGS = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'param',
	'source',
	'track',
	'wbr'
]);

function leadingIndentColumns(line: string): number {
	let columns = 0;
	for (let index = 0; index < line.length; index += 1) {
		const ch = line[index];
		if (ch === ' ') columns += 1;
		else if (ch === '\t') columns += 4;
		else break;
		if (columns > 512) return columns;
	}
	return columns;
}

function stripFencePrefix(line: string): string {
	let cursor = 0;
	const length = line.length;
	for (let depth = 0; depth < 128; depth += 1) {
		let spaces = 0;
		while (cursor < length && line[cursor] === ' ' && spaces < 3) {
			cursor += 1;
			spaces += 1;
		}
		if (cursor < length && line[cursor] === '>') {
			cursor += 1;
			if (cursor < length && line[cursor] === ' ') cursor += 1;
			continue;
		}
		break;
	}
	return line.slice(cursor);
}

function countRepeatedBlockquoteMarkers(line: string): number {
	let cursor = 0;
	const length = line.length;
	let count = 0;
	while (count <= MAX_REPEATED_MARKDOWN_MARKERS) {
		let spaces = 0;
		while (cursor < length && line[cursor] === ' ' && spaces < 3) {
			cursor += 1;
			spaces += 1;
		}
		if (cursor >= length || line[cursor] !== '>') break;
		cursor += 1;
		count += 1;
		if (count > MAX_REPEATED_MARKDOWN_MARKERS) return count;
		if (cursor < length && (line[cursor] === ' ' || line[cursor] === '\t')) cursor += 1;
	}
	return count;
}

function consumeListMarker(line: string, cursor: number): number {
	const length = line.length;
	const ch = line[cursor];
	if (!ch) return -1;
	let next = -1;
	if (ch === '-' || ch === '+' || ch === '*') {
		next = cursor + 1;
	} else if (ch >= '0' && ch <= '9') {
		let digits = 0;
		let p = cursor;
		while (p < length && line[p]! >= '0' && line[p]! <= '9' && digits < 9) {
			p += 1;
			digits += 1;
		}
		if (
			digits === 0 ||
			p >= length ||
			(line[p] !== '.' && line[p] !== ')') ||
			(line[p + 1] !== undefined && line[p + 1]! >= '0' && line[p + 1]! <= '9')
		) {
			return -1;
		}
		next = p + 1;
	} else {
		return -1;
	}
	if (next < length && line[next] !== ' ' && line[next] !== '\t' && line[next] !== '\r') {
		return -1;
	}
	return next;
}

function countRepeatedListMarkers(line: string): number {
	let cursor = 0;
	const length = line.length;
	// Skip optional leading blockquote container prefixes.
	for (let depth = 0; depth <= MAX_REPEATED_MARKDOWN_MARKERS && cursor < length; depth += 1) {
		let spaces = 0;
		while (cursor < length && line[cursor] === ' ' && spaces < 3) {
			cursor += 1;
			spaces += 1;
		}
		if (cursor < length && line[cursor] === '>') {
			cursor += 1;
			if (cursor < length && (line[cursor] === ' ' || line[cursor] === '\t')) cursor += 1;
			continue;
		}
		break;
	}
	let count = 0;
	while (count <= MAX_REPEATED_MARKDOWN_MARKERS) {
		let spaces = 0;
		while (
			cursor < length &&
			(line[cursor] === ' ' || line[cursor] === '\t') &&
			spaces < 3
		) {
			cursor += 1;
			spaces += 1;
		}
		const next = consumeListMarker(line, cursor);
		if (next < 0) break;
		cursor = next;
		if (cursor < length && (line[cursor] === ' ' || line[cursor] === '\t')) cursor += 1;
		count += 1;
		if (count > MAX_REPEATED_MARKDOWN_MARKERS) return count;
	}
	return count;
}

function precheckRepeatedMarkers(markdown: string): string | null {
	let lineStart = 0;
	let fenceChar: '`' | '~' | null = null;
	let fenceLength = 0;
	const length = markdown.length;
	while (lineStart <= length) {
		const newline = markdown.indexOf('\n', lineStart);
		const lineEnd = newline < 0 ? length : newline;
		let line = markdown.slice(lineStart, lineEnd);
		if (line.endsWith('\r')) line = line.slice(0, -1);
		if (lineStart === length && line.length === 0) break;

		const fenceLine = stripFencePrefix(line);
		if (fenceChar) {
			const closeMatch = /^(`{3,}|~{3,})[ \t]*$/.exec(fenceLine);
			if (
				closeMatch &&
				closeMatch[1]![0] === fenceChar &&
				closeMatch[1]!.length >= fenceLength
			) {
				fenceChar = null;
				fenceLength = 0;
			}
			if (newline < 0) break;
			lineStart = newline + 1;
			continue;
		}
		const openMatch = /^(`{3,}|~{3,})(.*)$/.exec(fenceLine);
		if (openMatch) {
			const marker = openMatch[1]!;
			const info = openMatch[2] ?? '';
			if (marker[0] !== '`' || !info.includes('`')) {
				fenceChar = marker[0] as '`' | '~';
				fenceLength = marker.length;
				if (newline < 0) break;
				lineStart = newline + 1;
				continue;
			}
		}
		if (leadingIndentColumns(line) >= 4) {
			// A deeply indented line that starts a nested list is rejected before
			// mdast's parser can become quadratic; ordinary indented code (129+
			// spaces included) still goes through AST parsing.
			if (leadingIndentColumns(line) > 512) {
				let firstNonSpace = 0;
				while (
					firstNonSpace < line.length &&
					(line[firstNonSpace] === ' ' || line[firstNonSpace] === '\t')
				) {
					firstNonSpace += 1;
				}
				const trimmed = line.slice(firstNonSpace);
				if (consumeListMarker(trimmed, 0) >= 0) {
					return `Markdown list nesting exceeds ${MAX_REPEATED_MARKDOWN_MARKERS} levels`;
				}
			}
			if (newline < 0) break;
			lineStart = newline + 1;
			continue;
		}
		if (countRepeatedBlockquoteMarkers(line) > MAX_REPEATED_MARKDOWN_MARKERS) {
			return `Markdown blockquote nesting exceeds ${MAX_REPEATED_MARKDOWN_MARKERS} levels`;
		}
		if (countRepeatedListMarkers(line) > MAX_REPEATED_MARKDOWN_MARKERS) {
			return `Markdown list nesting exceeds ${MAX_REPEATED_MARKDOWN_MARKERS} levels`;
		}
		if (newline < 0) break;
		lineStart = newline + 1;
	}
	return null;
}

function validateAstComplexity(
	root: MarkdownAstNode,
	enforceNodeLimit: boolean
): string | null {
	let nodeCount = 0;
	const stack: Array<{ node: MarkdownAstNode; containerDepth: number }> = [
		{ node: root, containerDepth: 0 }
	];
	while (stack.length > 0) {
		const { node, containerDepth } = stack.pop()!;
		nodeCount += 1;
		if (enforceNodeLimit && nodeCount > MAX_MARKDOWN_AST_NODES) {
			return `Markdown AST node count exceeds ${MAX_MARKDOWN_AST_NODES} nodes`;
		}
		const depth =
			containerDepth + (node.type === 'list' || node.type === 'blockquote' ? 1 : 0);
		if (depth > MAX_MARKDOWN_CONTAINER_DEPTH) {
			return `Markdown list nesting / blockquote nesting exceeds ${MAX_MARKDOWN_CONTAINER_DEPTH} levels`;
		}
		const children = node.children;
		if (children && children.length > 0) {
			for (let index = children.length - 1; index >= 0; index -= 1) {
				stack.push({ node: children[index]!, containerDepth: depth });
			}
		}
	}
	return null;
}

export function parseMarkdownAst(
	markdown: string,
	options: { enforceNodeLimit?: boolean; enforceSizeLimit?: boolean } = {}
): MarkdownAstResult {
	if (typeof markdown !== 'string') {
		return { ok: false, error: 'Markdown content must be a string' };
	}
	if (options.enforceSizeLimit !== false && markdown.length > MAX_MARKDOWN_AST_CHARS) {
		return {
			ok: false,
			error: `Markdown document is too large to validate (${markdown.length} characters exceeds ${MAX_MARKDOWN_AST_CHARS})`
		};
	}
	const markerError = precheckRepeatedMarkers(markdown);
	if (markerError) return { ok: false, error: markerError };
	let root: MarkdownAstNode;
	try {
		root = fromMarkdown(markdown) as unknown as MarkdownAstNode;
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : 'Markdown parse failed'
		};
	}
	const complexityError = validateAstComplexity(
		root,
		options.enforceNodeLimit !== false
	);
	if (complexityError) return { ok: false, error: complexityError };
	return { ok: true, root };
}

function mergeRanges(ranges: MarkdownProtectedRange[]): MarkdownProtectedRange[] {
	const sorted = ranges
		.filter((range) => range.end > range.start)
		.sort((left, right) => left.start - right.start || left.end - right.end);
	const merged: MarkdownProtectedRange[] = [];
	for (const range of sorted) {
		const last = merged[merged.length - 1];
		if (last && range.start <= last.end) {
			last.end = Math.max(last.end, range.end);
		} else {
			merged.push({ start: range.start, end: range.end });
		}
	}
	return merged;
}

export function collectProtectedRangesFromAst(
	root: MarkdownAstNode,
	sourceLength: number
): MarkdownProtectedRange[] {
	const ranges: MarkdownProtectedRange[] = [];
	const stack: MarkdownAstNode[] = [root];
	while (stack.length > 0) {
		const node = stack.pop()!;
		const rawNodeValue = (node.value ?? '').trim();
		const isProtectedNode =
			node.type === 'code' ||
			node.type === 'inlineCode' ||
			(node.type === 'html' &&
				(rawNodeValue.startsWith('<!--') ||
					/^<(?:pre|script|style|textarea)(?:\s[^>]*)?>[\s\S]*<\/(?:pre|script|style|textarea)\s*>$/i.test(
						rawNodeValue
					)));
		if (isProtectedNode && node.position) {
			const start = Math.max(0, Math.min(sourceLength, node.position.start.offset));
			const end = Math.max(start, Math.min(sourceLength, node.position.end.offset));
			if (end > start) ranges.push({ start, end });
		}
		const children = node.children;
		if (children && children.length > 0) {
			for (let index = children.length - 1; index >= 0; index -= 1) {
				stack.push(children[index]!);
			}
		}
	}
	return mergeRanges(ranges);
}

export interface MarkdownProtectedAnalysis {
	ranges: MarkdownProtectedRange[];
	error: string | null;
}

const PROTECTED_CACHE_ENTRIES = 32;
const PROTECTED_CACHE_CHARS = 2_000_000;
const protectedAnalysisCache = new Map<
	string,
	{ ranges: MarkdownProtectedRange[]; error: string | null; chars: number }
>();
let protectedAnalysisCacheChars = 0;

export function cacheProtectedAnalysis(
	markdown: string,
	ranges: MarkdownProtectedRange[],
	error: string | null
): void {
	const existing = protectedAnalysisCache.get(markdown);
	if (existing) {
		protectedAnalysisCache.delete(markdown);
		protectedAnalysisCacheChars -= existing.chars;
	}
	const chars = markdown.length;
	protectedAnalysisCache.set(markdown, { ranges, error, chars });
	protectedAnalysisCacheChars += chars;
	while (
		protectedAnalysisCache.size > PROTECTED_CACHE_ENTRIES ||
		protectedAnalysisCacheChars > PROTECTED_CACHE_CHARS
	) {
		const oldest = protectedAnalysisCache.entries().next().value;
		if (!oldest) break;
		protectedAnalysisCache.delete(oldest[0]);
		protectedAnalysisCacheChars -= oldest[1].chars;
	}
}

export function analyzeMarkdownProtected(rawMarkdown: string): MarkdownProtectedAnalysis {
	const cached = protectedAnalysisCache.get(rawMarkdown);
	if (cached) {
		protectedAnalysisCache.delete(rawMarkdown);
		protectedAnalysisCache.set(rawMarkdown, cached);
		return { ranges: cached.ranges, error: cached.error };
	}
	// Transformed input can legitimately contain many inline HTML nodes (e.g.
	// math spans), so protected-range analysis keeps depth/marker guards but
	// not the validation-only AST node-count cap.
	const parsed = parseMarkdownAst(rawMarkdown, {
		enforceNodeLimit: false,
		enforceSizeLimit: false
	});
	const result: MarkdownProtectedAnalysis = parsed.ok
		? {
				ranges: collectProtectedRangesFromAst(parsed.root, rawMarkdown.length),
				error: null
			}
		: { ranges: [], error: parsed.error };
	cacheProtectedAnalysis(rawMarkdown, result.ranges, result.error);
	return result;
}

export interface HtmlWrapperTracker {
	write(html: string): void;
	depth(): number;
}

/**
 * Tracks block HTML wrapper depth across document-order HTML tokens.
 * Uses htmlparser2's tokenizer so quoted attributes containing `>` and raw
 * script/style/textarea content are handled correctly.
 */
export function createHtmlWrapperTracker(): HtmlWrapperTracker {
	const stack: string[] = [];
	const parser = new Parser(
		{
			onopentag(name) {
				const lower = name.toLowerCase();
				if (VOID_HTML_TAGS.has(lower)) return;
				stack.push(lower);
			},
			onclosetag(name) {
				const lower = name.toLowerCase();
				if (VOID_HTML_TAGS.has(lower)) return;
				let index = stack.length - 1;
				while (index >= 0 && stack[index] !== lower) index -= 1;
				if (index >= 0) stack.length = index;
			}
		},
		{
			decodeEntities: false,
			recognizeSelfClosing: true,
			lowerCaseTags: true
		}
	);
	return {
		write(html: string) {
			if (html) parser.write(html);
		},
		depth() {
			return stack.length;
		}
	};
}

function extractHeadingText(heading: MarkdownAstNode): string {
	const parts: string[] = [];
	const stack: MarkdownAstNode[] = [];
	const children = heading.children ?? [];
	for (let index = children.length - 1; index >= 0; index -= 1) {
		stack.push(children[index]!);
	}
	while (stack.length > 0) {
		const node = stack.pop()!;
		if (node.type === 'text' || node.type === 'inlineCode') {
			if (typeof node.value === 'string') parts.push(node.value);
			continue;
		}
		if (node.type === 'html' || node.type === 'image' || node.type === 'imageReference') {
			continue;
		}
		if (node.type === 'break') {
			parts.push(' ');
			continue;
		}
		const nodeChildren = node.children;
		if (nodeChildren && nodeChildren.length > 0) {
			for (let index = nodeChildren.length - 1; index >= 0; index -= 1) {
				stack.push(nodeChildren[index]!);
			}
		}
	}
	return parts.join('').replace(/\s+/g, ' ').trim();
}

export function getFirstTopLevelH1(root: MarkdownAstNode): string {
	const wrapperTracker = createHtmlWrapperTracker();
	for (const child of root.children ?? []) {
		if (child.type === 'html') {
			wrapperTracker.write(child.value ?? '');
			continue;
		}
		if (child.type === 'heading' && child.depth === 1 && wrapperTracker.depth() === 0) {
			return extractHeadingText(child);
		}
	}
	return '';
}

/** Visit AST nodes in document order without recursion (deep trees stay safe). */
export function walkMarkdownAst(
	root: MarkdownAstNode,
	visitor: (node: MarkdownAstNode) => boolean | void
): void {
	const stack: MarkdownAstNode[] = [root];
	while (stack.length > 0) {
		const node = stack.pop()!;
		const descend = visitor(node);
		if (descend === false) continue;
		const children = node.children;
		if (children && children.length > 0) {
			for (let index = children.length - 1; index >= 0; index -= 1) {
				stack.push(children[index]!);
			}
		}
	}
}
