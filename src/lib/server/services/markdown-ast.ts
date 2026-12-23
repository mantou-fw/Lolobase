import { Parser } from 'htmlparser2';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { scanWikiLinks } from '../../domain/page/page-links.js';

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
	protectedRanges: MarkdownProtectedRange[];
}

export interface MarkdownAstFailure {
	ok: false;
	error: string;
}

export type MarkdownAstResult = MarkdownAstSuccess | MarkdownAstFailure;

export const MAX_MARKDOWN_AST_CHARS = 2_000_000;
export const MAX_MARKDOWN_AST_NODES = 50_000;
export const MAX_MARKDOWN_CONTAINER_DEPTH = 64;
export const MAX_MARKDOWN_LINES = 50_000;
export const MAX_MARKDOWN_RAW_ANGLE_BRACKETS = 30_000;
export const MAX_MARKDOWN_RAW_SQUARE_BRACKETS = 30_000;
export const MAX_MARKDOWN_RAW_BACKTICKS = 30_000;
export const MAX_MARKDOWN_RAW_EMPHASIS_MARKERS = 5_000;
export const MAX_MARKDOWN_LINE_CONTAINER_TOKENS = 512;
export const MAX_MARKDOWN_LINE_INDENT_COLUMNS = 512;
export const MAX_MARKDOWN_DELIMITER_RUN = 512;
export const MAX_MARKDOWN_HTML_WRAPPER_DEPTH = 64;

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

const PROTECTED_HTML_TAGS = new Set(['pre', 'script', 'style', 'textarea']);
const PROTECTED_HTML_TAG_RE = /<\/?(?:pre|script|style|textarea)(?=[\s/>])/i;

const WRAPPER_HTML_TAGS = new Set([
	'address',
	'article',
	'aside',
	'blockquote',
	'body',
	'center',
	'details',
	'dialog',
	'dir',
	'div',
	'dl',
	'fieldset',
	'figcaption',
	'figure',
	'footer',
	'form',
	'header',
	'hgroup',
	'html',
	'li',
	'main',
	'menu',
	'nav',
	'ol',
	'p',
	'pre',
	'section',
	'span',
	'summary',
	'table',
	'tbody',
	'td',
	'tfoot',
	'th',
	'thead',
	'tr',
	'ul'
]);

function firstHtmlTagName(value: string): string | null {
	let cursor = 0;
	const length = value.length;
	while (cursor < length) {
		const code = value.charCodeAt(cursor);
		if (code === 32 || code === 9 || code === 10 || code === 13) cursor += 1;
		else break;
	}
	if (cursor >= length || value.charCodeAt(cursor) !== 60) return null;
	cursor += 1;
	if (cursor < length && value.charCodeAt(cursor) === 47) cursor += 1;
	const start = cursor;
	while (cursor < length) {
		const code = value.charCodeAt(cursor);
		const isNameChar =
			(code >= 65 && code <= 90) ||
			(code >= 97 && code <= 122) ||
			(code >= 48 && code <= 57) ||
			code === 58 ||
			code === 45 ||
			code === 95;
		if (!isNameChar) break;
		cursor += 1;
	}
	if (cursor === start) return null;
	return value.slice(start, cursor).toLowerCase();
}

export function normalizeMarkdownPlainText(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

interface StatelessPrecheckResult {
	error: string | null;
	hasDeferredDelimiterRun: boolean;
}

function precheckMarkdownStateless(
	markdown: string,
	checkSizeLimit: boolean
): StatelessPrecheckResult {
	const length = markdown.length;
	if (checkSizeLimit && length > MAX_MARKDOWN_AST_CHARS) {
		return {
			error: `Markdown document is too large to validate (${length} characters exceeds ${MAX_MARKDOWN_AST_CHARS})`,
			hasDeferredDelimiterRun: false
		};
	}
	let rawAngles = 0;
	let rawSquares = 0;
	let rawBackticks = 0;
	let emphasisMarkers = 0;
	let hasDeferredDelimiterRun = false;
	let lineStart = 0;
	let lineCount = 1;

	while (lineStart <= length) {
		if (lineCount > MAX_MARKDOWN_LINES) {
			return {
				error: `Markdown document has too many lines (${lineCount} exceeds ${MAX_MARKDOWN_LINES})`,
				hasDeferredDelimiterRun
			};
		}
		const newline = markdown.indexOf('\n', lineStart);
		const lineEnd = newline < 0 ? length : newline;

		let cursor = lineStart;
		let indentColumns = 0;
		while (cursor < lineEnd) {
			const code = markdown.charCodeAt(cursor);
			if (code === 32) indentColumns += 1;
			else if (code === 9) indentColumns += 4;
			else break;
			if (indentColumns > MAX_MARKDOWN_LINE_INDENT_COLUMNS) {
				return {
					error: `Markdown leading indentation exceeds ${MAX_MARKDOWN_LINE_INDENT_COLUMNS} columns`,
					hasDeferredDelimiterRun
				};
			}
			cursor += 1;
		}

		let containerTokens = 0;
		let tokenCursor = cursor;
		while (tokenCursor < lineEnd && containerTokens <= MAX_MARKDOWN_LINE_CONTAINER_TOKENS) {
			while (tokenCursor < lineEnd) {
				const code = markdown.charCodeAt(tokenCursor);
				if (code === 32 || code === 9 || code === 13) tokenCursor += 1;
				else break;
			}
			if (tokenCursor >= lineEnd) break;
			const code = markdown.charCodeAt(tokenCursor);
			if (code === 62) {
				tokenCursor += 1;
				containerTokens += 1;
				continue;
			}
			if (code === 45 || code === 43 || code === 42) {
				const next = tokenCursor + 1;
				if (next < lineEnd) {
					const nextCode = markdown.charCodeAt(next);
					if (nextCode !== 32 && nextCode !== 9 && nextCode !== 13) break;
				}
				tokenCursor += 1;
				containerTokens += 1;
				continue;
			}
			if (code >= 48 && code <= 57) {
				let digitsCursor = tokenCursor;
				let digits = 0;
				while (
					digitsCursor < lineEnd &&
					markdown.charCodeAt(digitsCursor) >= 48 &&
					markdown.charCodeAt(digitsCursor) <= 57 &&
					digits < 9
				) {
					digitsCursor += 1;
					digits += 1;
				}
				if (digits === 0 || digitsCursor >= lineEnd) break;
				const delimiter = markdown.charCodeAt(digitsCursor);
				if (delimiter !== 46 && delimiter !== 41) break;
				const after = digitsCursor + 1;
				if (after < lineEnd) {
					const afterCode = markdown.charCodeAt(after);
					if (afterCode >= 48 && afterCode <= 57) break;
					if (afterCode !== 32 && afterCode !== 9 && afterCode !== 13) break;
				}
				tokenCursor = after;
				containerTokens += 1;
				continue;
			}
			break;
		}
		if (containerTokens > MAX_MARKDOWN_LINE_CONTAINER_TOKENS) {
			return {
				error: `Markdown list nesting / blockquote nesting marker count exceeds ${MAX_MARKDOWN_LINE_CONTAINER_TOKENS} tokens`,
				hasDeferredDelimiterRun
			};
		}

		let runChar = -1;
		let runLength = 0;
		for (let index = lineStart; index < lineEnd; index += 1) {
			const code = markdown.charCodeAt(index);
			if (code === 60) {
				rawAngles += 1;
				if (rawAngles > MAX_MARKDOWN_RAW_ANGLE_BRACKETS) {
					return {
						error: `Markdown raw "<" count exceeds ${MAX_MARKDOWN_RAW_ANGLE_BRACKETS}`,
						hasDeferredDelimiterRun
					};
				}
			} else if (code === 91) {
				rawSquares += 1;
				if (rawSquares > MAX_MARKDOWN_RAW_SQUARE_BRACKETS) {
					return {
						error: `Markdown raw "[" count exceeds ${MAX_MARKDOWN_RAW_SQUARE_BRACKETS}`,
						hasDeferredDelimiterRun
					};
				}
			} else if (code === 96) {
				rawBackticks += 1;
				if (rawBackticks > MAX_MARKDOWN_RAW_BACKTICKS) {
					return {
						error: `Markdown raw backtick count exceeds ${MAX_MARKDOWN_RAW_BACKTICKS}`,
						hasDeferredDelimiterRun
					};
				}
			} else if (code === 42 || code === 95) {
				emphasisMarkers += 1;
				if (emphasisMarkers > MAX_MARKDOWN_RAW_EMPHASIS_MARKERS) {
					return {
						error: `Markdown emphasis marker count exceeds ${MAX_MARKDOWN_RAW_EMPHASIS_MARKERS}`,
						hasDeferredDelimiterRun
					};
				}
			}
			if (code === runChar) runLength += 1;
			else {
				runChar = code;
				runLength = 1;
			}
			if (runLength > MAX_MARKDOWN_DELIMITER_RUN) {
				if (code === 42 || code === 95 || code === 126) {
					return {
						error: `Markdown repeated delimiter run exceeds ${MAX_MARKDOWN_DELIMITER_RUN} characters`,
						hasDeferredDelimiterRun
					};
				}
				if (code === 96 || code === 91 || code === 93 || code === 60 || code === 62) {
					hasDeferredDelimiterRun = true;
				}
			}
		}

		if (newline < 0) break;
		lineStart = newline + 1;
		lineCount += 1;
	}
	return { error: null, hasDeferredDelimiterRun };
}

function validateDeferredDelimiterRuns(
	markdown: string,
	protectedRanges: readonly MarkdownProtectedRange[]
): string | null {
	let rangeIndex = 0;
	let runChar = -1;
	let runLength = 0;
	const length = markdown.length;
	for (let index = 0; index < length; index += 1) {
		while (
			rangeIndex < protectedRanges.length &&
			protectedRanges[rangeIndex]!.end <= index
		) {
			rangeIndex += 1;
		}
		const range = protectedRanges[rangeIndex];
		if (range && index >= range.start && index < range.end) {
			index = range.end - 1;
			runChar = -1;
			runLength = 0;
			continue;
		}
		const code = markdown.charCodeAt(index);
		if (code === 96 || code === 91 || code === 93 || code === 60 || code === 62) {
			if (code === runChar) runLength += 1;
			else {
				runChar = code;
				runLength = 1;
			}
			if (runLength > MAX_MARKDOWN_DELIMITER_RUN) {
				return `Markdown repeated delimiter run exceeds ${MAX_MARKDOWN_DELIMITER_RUN} characters`;
			}
		} else {
			runChar = -1;
			runLength = 0;
		}
	}
	return null;
}

function sameLengthWikiReplacement(original: string, display: string): string {
	let output = '';
	let displayIndex = 0;
	for (let index = 0; index < original.length; index += 1) {
		const ch = original[index]!;
		if (ch === '\n' || ch === '\r') {
			output += ch;
			continue;
		}
		while (
			displayIndex < display.length &&
			(display[displayIndex] === '\n' || display[displayIndex] === '\r')
		) {
			displayIndex += 1;
		}
		if (displayIndex < display.length) {
			output += display[displayIndex]!;
			displayIndex += 1;
		} else {
			output += ' ';
		}
	}
	return output;
}

/**
 * mdast's bracket parser becomes quadratic on thousands of `[[...]]` wiki
 * links. Replace wiki spans with their display label at the exact same length
 * (preserving newlines/offsets) so AST structure stays linear; wiki source
 * mapping still scans the raw markdown.
 */
function prepareMarkdownForAst(markdown: string): string {
	if (!markdown.includes('[[')) return markdown;
	let output = '';
	let cursor = 0;
	let changed = false;
	scanWikiLinks(markdown, 0, markdown.length, (match) => {
		const display = (match.label ?? match.rawTarget).trim() || match.rawTarget.trim();
		const original = markdown.slice(match.start, match.end);
		output += markdown.slice(cursor, match.start);
		output += sameLengthWikiReplacement(original, display);
		cursor = match.end;
		changed = true;
	});
	if (!changed) return markdown;
	output += markdown.slice(cursor);
	return output;
}

interface AstStructureAnalysis {
	error: string | null;
	protectedRanges: MarkdownProtectedRange[];
}

function mergeProtectedRanges(ranges: MarkdownProtectedRange[]): MarkdownProtectedRange[] {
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

function analyzeAstStructure(
	root: MarkdownAstNode,
	sourceLength: number,
	enforceNodeLimit: boolean
): AstStructureAnalysis {
	const ranges: MarkdownProtectedRange[] = [];
	const addRange = (start: number, end: number): void => {
		const clampedStart = Math.max(0, Math.min(sourceLength, start));
		const clampedEnd = Math.max(clampedStart, Math.min(sourceLength, end));
		if (clampedEnd > clampedStart) {
			ranges.push({ start: clampedStart, end: clampedEnd });
		}
	};
	const protectedHtmlStack: Array<{ name: string; start: number }> = [];
	let currentStart = 0;
	let currentEnd = 0;
	let currentValueLength = 1;
	let htmlWriteBase = 0;
	let htmlWrittenLength = 0;
	let htmlParser: Parser;
	htmlParser = new Parser(
		{
			onopentag(name) {
				const lower = name.toLowerCase();
				if (PROTECTED_HTML_TAGS.has(lower)) {
					const localStart = Math.max(
						0,
						Math.min(currentValueLength, htmlParser.startIndex - htmlWriteBase)
					);
					protectedHtmlStack.push({
						name: lower,
						start: Math.min(currentEnd, currentStart + localStart)
					});
				}
			},
			onclosetag(name) {
				const lower = name.toLowerCase();
				if (!PROTECTED_HTML_TAGS.has(lower)) return;
				const localEnd = Math.max(
					0,
					Math.min(currentValueLength, htmlParser.endIndex + 1 - htmlWriteBase)
				);
				for (let index = protectedHtmlStack.length - 1; index >= 0; index -= 1) {
					if (protectedHtmlStack[index]!.name === lower) {
						const opened = protectedHtmlStack[index]!;
						addRange(opened.start, Math.min(currentEnd, currentStart + localEnd));
						protectedHtmlStack.length = index;
						break;
					}
				}
			}
		},
		{
			decodeEntities: false,
			recognizeSelfClosing: true,
			lowerCaseTags: true
		}
	);

	let nodeCount = 0;
	const wrapperTracker = createHtmlWrapperTracker();
	const stack: Array<{ node: MarkdownAstNode; containerDepth: number }> = [
		{ node: root, containerDepth: 0 }
	];
	let complexityError: string | null = null;
	while (stack.length > 0) {
		const { node, containerDepth } = stack.pop()!;
		nodeCount += 1;
		if (enforceNodeLimit && nodeCount > MAX_MARKDOWN_AST_NODES) {
			complexityError = `Markdown AST node count exceeds ${MAX_MARKDOWN_AST_NODES} nodes`;
			break;
		}
		const depth =
			containerDepth + (node.type === 'list' || node.type === 'blockquote' ? 1 : 0);
		if (depth > MAX_MARKDOWN_CONTAINER_DEPTH) {
			complexityError = `Markdown list nesting / blockquote nesting exceeds ${MAX_MARKDOWN_CONTAINER_DEPTH} levels`;
			break;
		}
		const position = node.position;
		if (position) {
			currentStart = Math.max(0, Math.min(sourceLength, position.start.offset));
			currentEnd = Math.max(currentStart, Math.min(sourceLength, position.end.offset));
			if (node.type === 'code' || node.type === 'inlineCode') {
				addRange(currentStart, currentEnd);
			} else if (node.type === 'html' && typeof node.value === 'string') {
				const value = node.value;
				if (value.trimStart().startsWith('<!--')) {
					addRange(currentStart, currentEnd);
				} else {
					const tagName = firstHtmlTagName(value);
					if (tagName && WRAPPER_HTML_TAGS.has(tagName)) {
						wrapperTracker.write(value);
						if (wrapperTracker.wrapperDepth() > MAX_MARKDOWN_HTML_WRAPPER_DEPTH) {
							complexityError = `Markdown raw HTML wrapper nesting exceeds ${MAX_MARKDOWN_HTML_WRAPPER_DEPTH} levels`;
							break;
						}
					}
					let needsProtectedParser = false;
					if (tagName && PROTECTED_HTML_TAGS.has(tagName)) {
						needsProtectedParser = true;
					} else {
						const firstTagEnd = value.indexOf('>');
						needsProtectedParser =
							firstTagEnd >= 0 &&
							value.indexOf('<', firstTagEnd + 1) >= 0 &&
							PROTECTED_HTML_TAG_RE.test(value);
					}
					if (needsProtectedParser) {
						currentValueLength = value.length;
						htmlWriteBase = htmlWrittenLength;
						htmlParser.write(value);
						htmlWrittenLength += value.length;
					}
				}
			}
		}
		const children = node.children;
		if (children && children.length > 0) {
			for (let index = children.length - 1; index >= 0; index -= 1) {
				stack.push({ node: children[index]!, containerDepth: depth });
			}
		}
	}
	if (complexityError) return { error: complexityError, protectedRanges: [] };
	for (const opened of protectedHtmlStack) {
		addRange(opened.start, sourceLength);
	}
	return { error: null, protectedRanges: mergeProtectedRanges(ranges) };
}

export function parseMarkdownAst(
	markdown: string,
	options: { enforceNodeLimit?: boolean; enforceSizeLimit?: boolean } = {}
): MarkdownAstResult {
	if (typeof markdown !== 'string') {
		return { ok: false, error: 'Markdown content must be a string' };
	}
	const prepared = prepareMarkdownForAst(markdown);
	const precheck = precheckMarkdownStateless(prepared, options.enforceSizeLimit !== false);
	if (precheck.error) return { ok: false, error: precheck.error };
	let root: MarkdownAstNode;
	try {
		root = unified().use(remarkParse).parse(prepared) as unknown as MarkdownAstNode;
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : 'Markdown parse failed'
		};
	}
	const structure = analyzeAstStructure(
		root,
		prepared.length,
		options.enforceNodeLimit !== false
	);
	if (structure.error) return { ok: false, error: structure.error };
	const protectedRanges = structure.protectedRanges;
	if (precheck.hasDeferredDelimiterRun) {
		const deferredError = validateDeferredDelimiterRuns(prepared, protectedRanges);
		if (deferredError) return { ok: false, error: deferredError };
	}
	return { ok: true, root, protectedRanges };
}

export function collectProtectedRangesFromAst(
	root: MarkdownAstNode,
	sourceLength: number
): MarkdownProtectedRange[] {
	return analyzeAstStructure(root, sourceLength, false).protectedRanges;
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
	// math spans), so protected-range analysis keeps stateless guards and AST
	// depth checks but not the validation-only AST node-count cap.
	const parsed = parseMarkdownAst(rawMarkdown, {
		enforceNodeLimit: false,
		enforceSizeLimit: false
	});
	const result: MarkdownProtectedAnalysis = parsed.ok
		? { ranges: parsed.protectedRanges, error: null }
		: { ranges: [], error: parsed.error };
	cacheProtectedAnalysis(rawMarkdown, result.ranges, result.error);
	return result;
}

export interface HtmlWrapperTracker {
	write(html: string): void;
	/** All open non-void HTML/MDX wrappers (used for top-level H1 tracking). */
	depth(): number;
	/** Nested known HTML wrapper tags only (used for the depth cap). */
	wrapperDepth(): number;
}

/**
 * Linear O(1) per open/close HTML wrapper depth tracker. Uses htmlparser2's
 * tokenizer so quoted attributes containing `>` and raw script/style/textarea
 * content are handled correctly.
 */
export function createHtmlWrapperTracker(): HtmlWrapperTracker {
	const counts = new Map<string, number>();
	let depth = 0;
	let wrapperDepth = 0;
	const parser = new Parser(
		{
			onopentag(name) {
				const lower = name.toLowerCase();
				if (VOID_HTML_TAGS.has(lower)) return;
				counts.set(lower, (counts.get(lower) ?? 0) + 1);
				depth += 1;
				if (WRAPPER_HTML_TAGS.has(lower)) wrapperDepth += 1;
			},
			onclosetag(name) {
				const lower = name.toLowerCase();
				if (VOID_HTML_TAGS.has(lower)) return;
				const count = counts.get(lower) ?? 0;
				if (count <= 0) return;
				if (count === 1) counts.delete(lower);
				else counts.set(lower, count - 1);
				depth = Math.max(0, depth - 1);
				if (WRAPPER_HTML_TAGS.has(lower)) {
					wrapperDepth = Math.max(0, wrapperDepth - 1);
				}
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
			return depth;
		},
		wrapperDepth() {
			return wrapperDepth;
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
	return normalizeMarkdownPlainText(parts.join(''));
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
