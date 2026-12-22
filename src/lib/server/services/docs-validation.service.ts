import path from 'node:path';
import { parseDocument } from 'htmlparser2';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { parseDocsManifest, type DocsManifest } from '../../domain/docs/docs-manifest.js';
import { getManifestNavGroups } from '../../domain/docs/docs-manifest.js';
import {
	isReservedPath,
	isValidPagePath,
	normalizePagePath
} from '../../domain/page/page-path.js';
import { tagListSchema } from '../../domain/page/page.schema.js';
import { renderMarkdownDocumentWithAudit, type RenderMarkdownAuditHeading } from './markdown.service.js';
import { parseOpenApiDocument } from './openapi.service.js';

export interface DocsValidationFile {
	path: string;
	content: string;
}

export type DocsValidationIssueCode =
	| 'invalid_path'
	| 'invalid_frontmatter'
	| 'dead_link'
	| 'invalid_link'
	| 'invalid_manifest'
	| 'invalid_openapi'
	| 'invalid_markdown'
	| 'duplicate_page_path';

export interface DocsValidationIssue {
	code: DocsValidationIssueCode;
	path: string;
	line?: number;
	message: string;
}

export interface DocsValidationResult {
	ok: boolean;
	filesChecked: number;
	manifestPath: string | null;
	openApiFiles: string[];
	issues: DocsValidationIssue[];
	errorCount: number;
}

export interface DocsValidationOptions {
	docsRoot?: string;
	manifestPath?: string;
	existingPagePaths?: Iterable<string>;
	/** When false, skips manifest navigation/openapi.page existence checks (default true). */
	validateManifestPageReferences?: boolean;
}

export interface NormalizedDocMetadata {
	frontmatter: Record<string, unknown>;
	body: string;
	title: string;
	description: string;
	icon: string;
	tags: string[];
	publishState: 'published' | 'draft';
	visibility?: 'public' | 'workspace' | 'private';
	openapi?: string;
}

export interface ParsedDocMarkdown {
	frontmatter: Record<string, unknown>;
	body: string;
	issues: DocsValidationIssue[];
}

export interface ParsedDocFile {
	frontmatter: Record<string, unknown>;
	body: string;
	metadata: NormalizedDocMetadata | null;
	issues: DocsValidationIssue[];
}

const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;
const DOC_FRONTMATTER_SCHEMA = z
	.object({
		title: z.string().trim().min(1, 'title must not be empty').max(180, 'title is too long').optional(),
		description: z.string().trim().max(400, 'description is too long').optional(),
		icon: z.string().trim().max(16, 'icon is too long').optional(),
		tags: z
			.union([
				z.array(z.string().trim().min(1).max(64)).max(20),
				z.string().trim().max(1000)
			])
			.optional(),
		publishState: z.enum(['published', 'draft']).optional(),
		status: z.enum(['published', 'draft']).optional(),
		visibility: z.enum(['public', 'workspace', 'private']).optional(),
		openapi: z.string().trim().max(160).optional()
	})
	.passthrough();

const MAX_VALIDATED_MARKDOWN_CHARS = 2_000_000;
const MAX_MARKDOWN_NESTING_DEPTH = 64;
const MAX_MARKDOWN_INDENT_COLUMNS = 256;
const MAX_MDX_TAG_COUNT = 20_000;
const MAX_MDX_TAG_SCAN_CHARS = 4096;
const DOC_ANALYSIS_CACHE_ENTRIES = 512;
const DOC_ANALYSIS_CACHE_CHARS = 16_000_000;

export function normalizeDocsInputPath(raw: string): string | null {
	const trimmed = raw.replace(/^\uFEFF/, '').trim().replace(/\\/g, '/');
	if (!trimmed || trimmed.startsWith('/') || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
	const withoutDot = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
	if (!withoutDot) return null;
	const segments = withoutDot.split('/');
	if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
	return segments.join('/');
}

export function normalizeDocsRoot(raw?: string): string {
	const trimmed = (raw ?? '').trim().replace(/^\/+|\/+$/g, '').replace(/\\/g, '/');
	if (!trimmed) return '';
	const normalized = normalizeDocsInputPath(trimmed);
	return normalized ?? '';
}

export function isMarkdownDocPath(rawPath: string): boolean {
	return /\.(?:md|mdx)$/i.test(rawPath);
}

export function mapDocsFilePathToPagePath(
	rawPath: string,
	docsRoot = ''
): string | null {
	const normalized = normalizeDocsInputPath(rawPath);
	if (!normalized || !isMarkdownDocPath(normalized)) return null;
	const root = normalizeDocsRoot(docsRoot);
	let relative = normalized;
	if (root) {
		if (!normalized.startsWith(`${root}/`)) return null;
		relative = normalized.slice(root.length + 1);
	}
	const withoutExt = relative.replace(/\.(?:md|mdx)$/i, '');
	const pagePath = normalizePagePath(withoutExt);
	if (!pagePath || isReservedPath(pagePath) || !isValidPagePath(pagePath)) return null;
	return pagePath;
}

function contentLooksLikeOpenApi(content: string): boolean {
	const trimmed = content.trim();
	if (!trimmed) return false;
	try {
		const parsed: unknown = parseYaml(trimmed);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
		const openapi = (parsed as Record<string, unknown>).openapi;
		return typeof openapi === 'string' || typeof openapi === 'number';
	} catch {
		return false;
	}
}

export function isOpenApiCandidatePath(rawPath: string): boolean {
	const normalized = normalizeDocsInputPath(rawPath) ?? rawPath;
	const base = normalized.split('/').pop()?.toLowerCase() ?? '';
	if (!/\.(?:json|ya?ml)$/.test(base)) return false;
	if (/^(?:openapi(?:\.[^/]*)?|.*\.openapi)\.(?:json|ya?ml)$/i.test(base)) {
		return true;
	}
	return /(?:^|\/)(?:docs\/)?api\//i.test(normalized);
}

export function isOpenApiSpecPath(rawPath: string, content = ''): boolean {
	const normalized = normalizeDocsInputPath(rawPath) ?? rawPath;
	const base = normalized.split('/').pop()?.toLowerCase() ?? '';
	if (!/\.(?:json|ya?ml)$/.test(base)) return false;
	if (/^(?:openapi(?:\.[^/]*)?|.*\.openapi)\.(?:json|ya?ml)$/i.test(base)) {
		return true;
	}
	if (!/\bapi\b/i.test(normalized)) return false;
	if (!content) return false;
	return contentLooksLikeOpenApi(content);
}

function issue(
	code: DocsValidationIssueCode,
	issuePath: string,
	message: string,
	line?: number
): DocsValidationIssue {
	return { code, path: issuePath, ...(line ? { line } : {}), message };
}

export function parseMarkdownFrontmatter(
	filePath: string,
	content: string
): ParsedDocMarkdown {
	const normalizedContent = content.replace(/^\uFEFF/, '');
	const match = FRONTMATTER_RE.exec(normalizedContent);
	if (!match) {
		if (/^---[ \t]*\r?\n/.test(normalizedContent)) {
			return {
				frontmatter: {},
				body: normalizedContent,
				issues: [
					issue('invalid_frontmatter', filePath, 'Unclosed YAML frontmatter delimiter')
				]
			};
		}
		return { frontmatter: {}, body: normalizedContent, issues: [] };
	}
	let parsed: unknown;
	try {
		parsed = parseYaml(match[1] ?? '');
	} catch (error) {
		return {
			frontmatter: {},
			body: normalizedContent.slice(match[0].length),
			issues: [
				issue(
					'invalid_frontmatter',
					filePath,
					`Invalid frontmatter YAML: ${error instanceof Error ? error.message : 'parse failed'}`
				)
			]
		};
	}
	const frontmatter = parsed ?? {};
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
		return {
			frontmatter: {},
			body: normalizedContent.slice(match[0].length),
			issues: [issue('invalid_frontmatter', filePath, 'Frontmatter must be a YAML object')]
		};
	}
	return {
		frontmatter: frontmatter as Record<string, unknown>,
		body: normalizedContent.slice(match[0].length),
		issues: []
	};
}

interface HtmlDomNode {
	type?: string;
	name?: string;
	attribs?: Record<string, string>;
	data?: string;
	children?: HtmlDomNode[];
	startIndex?: number | null;
}

interface DocLink {
	raw: string;
	line: number;
}

interface DocAnalysisSuccess {
	ok: true;
	headings: Array<{ depth: number; id: string }>;
	headingIds: Set<string>;
	links: DocLink[];
	firstH1: string;
}

interface DocAnalysisFailure {
	ok: false;
	error: string;
}

type DocAnalysisResult = DocAnalysisSuccess | DocAnalysisFailure;

interface CachedAnalysis {
	result: DocAnalysisResult;
	chars: number;
}

const docAnalysisCache = new Map<string, CachedAnalysis>();
let docAnalysisCacheChars = 0;

export function getDocsValidationCacheStatsForTests(): { entries: number; chars: number } {
	return { entries: docAnalysisCache.size, chars: docAnalysisCacheChars };
}

export function resetDocsValidationCacheForTests(): void {
	docAnalysisCache.clear();
	docAnalysisCacheChars = 0;
}

function markdownParseErrorMessage(error: unknown): string {
	const detail =
		error instanceof Error && error.message
			? error.message
			: typeof error === 'string'
				? error
				: 'parse failed';
	return `Unable to parse Markdown structure: ${detail}`;
}

interface SourceRange {
	start: number;
	end: number;
}

interface MarkdownComplexityResult {
	error: string | null;
	ignoredRanges: SourceRange[];
}

interface ScanTagResult {
	complete: boolean;
	end: number;
	name: string;
	closing: boolean;
	selfClosing: boolean;
}

function mergeIgnoredRanges(ranges: SourceRange[]): SourceRange[] {
	const sorted = ranges
		.filter((range) => range.end > range.start)
		.sort((a, b) => a.start - b.start || a.end - b.end);
	const merged: SourceRange[] = [];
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

function isOffsetIgnored(index: number, ranges: SourceRange[]): boolean {
	let low = 0;
	let high = ranges.length - 1;
	while (low <= high) {
		const mid = (low + high) >>> 1;
		const range = ranges[mid]!;
		if (index < range.start) high = mid - 1;
		else if (index >= range.end) low = mid + 1;
		else return true;
	}
	return false;
}

function scanMdxTagAt(body: string, start: number): ScanTagResult | null {
	let cursor = start + 1;
	let closing = false;
	if (body[cursor] === '/') {
		closing = true;
		cursor += 1;
	}
	const first = body[cursor];
	if (!first || !/[A-Z]/.test(first)) return null;
	const nameStart = cursor;
	while (cursor < body.length && /[A-Za-z0-9]/.test(body[cursor]!)) cursor += 1;
	const name = body.slice(nameStart, cursor);
	const limit = Math.min(body.length, start + MAX_MDX_TAG_SCAN_CHARS);
	let quote: string | null = null;
	let lastNonWhitespace = '';
	while (cursor < limit) {
		const ch = body[cursor]!;
		if (quote) {
			if (ch === quote) {
				quote = null;
				lastNonWhitespace = ch;
				cursor += 1;
				continue;
			}
			if (ch === '<') {
				const next = body[cursor + 1];
				const afterSlash = next === '/' ? body[cursor + 2] : next;
				if (next && /[A-Z]/.test(next)) {
					return { complete: false, end: cursor, name, closing, selfClosing: false };
				}
				if (next === '/' && afterSlash && /[A-Z]/.test(afterSlash)) {
					return { complete: false, end: cursor, name, closing, selfClosing: false };
				}
			}
			lastNonWhitespace = ch;
			cursor += 1;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			lastNonWhitespace = ch;
			cursor += 1;
			continue;
		}
		if (ch === '<') {
			return { complete: false, end: cursor, name, closing, selfClosing: false };
		}
		if (ch === '>') {
			return {
				complete: true,
				end: cursor + 1,
				name,
				closing,
				selfClosing: lastNonWhitespace === '/'
			};
		}
		if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
			lastNonWhitespace = ch;
		}
		cursor += 1;
	}
	return { complete: false, end: cursor, name, closing, selfClosing: false };
}

function scanMdxTagComplexity(
	body: string,
	codeRanges: SourceRange[]
): MarkdownComplexityResult {
	const extraRanges: SourceRange[] = [];
	const stack: string[] = [];
	let tagCount = 0;
	let backslashRun = 0;
	let i = 0;
	let rangeIndex = 0;
	const length = body.length;
	while (i < length) {
		while (rangeIndex < codeRanges.length && codeRanges[rangeIndex]!.end <= i) {
			rangeIndex += 1;
		}
		const range = codeRanges[rangeIndex];
		if (range && i >= range.start && i < range.end) {
			i = range.end;
			continue;
		}
		const ch = body[i]!;
		if (ch === '\\') {
			backslashRun += 1;
			i += 1;
			continue;
		}
		const escaped = backslashRun % 2 === 1;
		backslashRun = 0;
		if (ch === '`') {
			let runEnd = i + 1;
			while (runEnd < length && body[runEnd] === '`') runEnd += 1;
			const run = body.slice(i, runEnd);
			const lineEnd = body.indexOf('\n', runEnd);
			const lineLimit = lineEnd < 0 ? length : lineEnd;
			const close = body.indexOf(run, runEnd);
			if (
				close >= 0 &&
				close + run.length <= lineLimit &&
				close - runEnd <= MAX_MDX_TAG_SCAN_CHARS
			) {
				extraRanges.push({ start: i, end: close + run.length });
				i = close + run.length;
				continue;
			}
			i = runEnd;
			continue;
		}
		if (ch === '<' && !escaped) {
			if (body.startsWith('<!--', i)) {
				const close = body.indexOf('-->', i + 4);
				const end = close < 0 ? length : close + 3;
				extraRanges.push({ start: i, end });
				i = end;
				continue;
			}
			const tag = scanMdxTagAt(body, i);
			if (tag) {
				tagCount += 1;
				if (tagCount > MAX_MDX_TAG_COUNT) {
					return {
						error: `Markdown component usage exceeds ${MAX_MDX_TAG_COUNT} tags`,
						ignoredRanges: mergeIgnoredRanges([...codeRanges, ...extraRanges])
					};
				}
				if (!tag.complete) {
					if (!tag.closing) {
						stack.push(tag.name);
						if (stack.length > MAX_MARKDOWN_NESTING_DEPTH) {
							return {
								error: `Markdown component nesting exceeds ${MAX_MARKDOWN_NESTING_DEPTH} levels`,
								ignoredRanges: mergeIgnoredRanges([...codeRanges, ...extraRanges])
							};
						}
					}
					i = Math.max(i + 1, tag.end);
					continue;
				}
				if (!tag.selfClosing) {
					if (tag.closing) {
						if (stack.length > 0 && stack[stack.length - 1] === tag.name) {
							stack.pop();
						}
					} else {
						stack.push(tag.name);
						if (stack.length > MAX_MARKDOWN_NESTING_DEPTH) {
							return {
								error: `Markdown component nesting exceeds ${MAX_MARKDOWN_NESTING_DEPTH} levels`,
								ignoredRanges: mergeIgnoredRanges([...codeRanges, ...extraRanges])
							};
						}
					}
				}
				i = tag.end;
				continue;
			}
		}
		i += 1;
	}
	return {
		error: null,
		ignoredRanges: mergeIgnoredRanges([...codeRanges, ...extraRanges])
	};
}

function scanMarkdownComplexity(body: string): MarkdownComplexityResult {
	const ignoredRanges: SourceRange[] = [];
	const addRange = (start: number, end: number): void => {
		if (end <= start) return;
		const last = ignoredRanges[ignoredRanges.length - 1];
		if (last && start <= last.end) {
			last.end = Math.max(last.end, end);
		} else {
			ignoredRanges.push({ start, end });
		}
	};
	if (body.length > MAX_VALIDATED_MARKDOWN_CHARS) {
		return {
			error: `Markdown document is too large to validate (${body.length} characters exceeds ${MAX_VALIDATED_MARKDOWN_CHARS})`,
			ignoredRanges
		};
	}
	let fence: { char: string; len: number } | null = null;
	let indentedCodeActive = false;
	let prevBlank = true;
	let inHtmlComment = false;
	const listBases: number[] = [];
	const length = body.length;
	let lineStart = 0;
	while (lineStart <= length) {
		const newline = body.indexOf('\n', lineStart);
		const lineEnd = newline < 0 ? length : newline;
		const lineEndWithNewline = newline < 0 ? length : newline + 1;
		const nextLineStart = newline < 0 ? length + 1 : newline + 1;

		if (fence) {
			addRange(lineStart, lineEndWithNewline);
			let cursor = lineStart;
			while (cursor < lineEnd) {
				while (cursor < lineEnd && (body[cursor] === ' ' || body[cursor] === '\t')) {
					cursor += 1;
				}
				if (cursor < lineEnd && body[cursor] === '>') {
					cursor += 1;
					if (cursor < lineEnd && (body[cursor] === ' ' || body[cursor] === '\t')) {
						cursor += 1;
					}
					continue;
				}
				break;
			}
			let runEnd = cursor;
			while (runEnd < lineEnd && body[runEnd] === fence.char) runEnd += 1;
			if (runEnd - cursor >= fence.len) {
				let tail = runEnd;
				while (tail < lineEnd && (body[tail] === ' ' || body[tail] === '\t')) tail += 1;
				if (tail === lineEnd) fence = null;
			}
			prevBlank = false;
			indentedCodeActive = false;
			lineStart = nextLineStart;
			continue;
		}

		if (inHtmlComment) {
			addRange(lineStart, lineEndWithNewline);
			const close = body.indexOf('-->', lineStart);
			if (close >= 0 && close < lineEnd) inHtmlComment = false;
			prevBlank = false;
			indentedCodeActive = false;
			lineStart = nextLineStart;
			continue;
		}

		let rawBlank = true;
		for (let index = lineStart; index < lineEnd; index += 1) {
			if (body[index] !== ' ' && body[index] !== '\t') {
				rawBlank = false;
				break;
			}
		}
		if (rawBlank) {
			if (indentedCodeActive) addRange(lineStart, lineEndWithNewline);
			prevBlank = true;
			lineStart = nextLineStart;
			continue;
		}

		{
			let commentCursor = lineStart;
			while (
				commentCursor < lineEnd &&
				(body[commentCursor] === ' ' || body[commentCursor] === '\t')
			) {
				commentCursor += 1;
			}
			if (body.startsWith('<!--', commentCursor)) {
				const close = body.indexOf('-->', commentCursor + 4);
				if (close < 0 || close >= lineEnd) {
					inHtmlComment = true;
					addRange(lineStart, lineEndWithNewline);
					prevBlank = false;
					indentedCodeActive = false;
					lineStart = nextLineStart;
					continue;
				}
			}
		}

		let cursor = lineStart;
		let col = 0;
		let quoteDepth = 0;
		const markers: Array<{ indent: number; width: number }> = [];
		let wsCols = 0;
		let contentIndent = 0;
		let contentStart = lineEnd;
		let broke = false;
		while (cursor < lineEnd) {
			wsCols = 0;
			while (cursor < lineEnd) {
				const ch = body[cursor];
				if (ch === ' ') {
					col += 1;
					wsCols += 1;
					cursor += 1;
				} else if (ch === '\t') {
					col += 4;
					wsCols += 4;
					cursor += 1;
				} else {
					break;
				}
				if (col > MAX_MARKDOWN_INDENT_COLUMNS) {
					return {
						error: `Markdown indentation exceeds ${MAX_MARKDOWN_INDENT_COLUMNS} columns`,
						ignoredRanges
					};
				}
			}
			if (cursor < lineEnd && body[cursor] === '>') {
				quoteDepth += 1;
				if (quoteDepth > MAX_MARKDOWN_NESTING_DEPTH) {
					return {
						error: `Markdown blockquote nesting exceeds ${MAX_MARKDOWN_NESTING_DEPTH} levels`,
						ignoredRanges
					};
				}
				cursor += 1;
				if (cursor < lineEnd && (body[cursor] === ' ' || body[cursor] === '\t')) {
					cursor += 1;
				}
				continue;
			}
			let markerWidth = 0;
			if (cursor < lineEnd) {
				const ch = body[cursor];
				if (
					(ch === '-' || ch === '+' || ch === '*') &&
					(cursor + 1 >= lineEnd ||
						body[cursor + 1] === ' ' ||
						body[cursor + 1] === '\t')
				) {
					markerWidth = 1;
				} else if (ch >= '0' && ch <= '9') {
					let digitsEnd = cursor;
					while (
						digitsEnd < lineEnd &&
						digitsEnd - cursor < 9 &&
						body[digitsEnd]! >= '0' &&
						body[digitsEnd]! <= '9'
					) {
						digitsEnd += 1;
					}
					if (
						digitsEnd < lineEnd &&
						(body[digitsEnd] === '.' || body[digitsEnd] === ')') &&
						(digitsEnd + 1 >= lineEnd ||
							body[digitsEnd + 1] === ' ' ||
							body[digitsEnd + 1] === '\t')
					) {
						markerWidth = digitsEnd - cursor + 1;
					}
				}
			}
			if (markerWidth > 0) {
				markers.push({ indent: col, width: markerWidth });
				if (markers.length > MAX_MARKDOWN_NESTING_DEPTH) {
					return {
						error: `Markdown list nesting exceeds ${MAX_MARKDOWN_NESTING_DEPTH} levels`,
						ignoredRanges
					};
				}
				col += markerWidth;
				cursor += markerWidth;
				continue;
			}
			contentIndent = wsCols;
			contentStart = cursor;
			broke = true;
			break;
		}
		if (!broke) {
			contentIndent = wsCols;
			contentStart = lineEnd;
		}

		let lineBlank = true;
		for (let index = contentStart; index < lineEnd; index += 1) {
			if (body[index] !== ' ' && body[index] !== '\t') {
				lineBlank = false;
				break;
			}
		}
		if (lineBlank) {
			if (indentedCodeActive) addRange(lineStart, lineEndWithNewline);
			prevBlank = true;
			lineStart = nextLineStart;
			continue;
		}

		let effectiveIndent = contentIndent;
		if (markers.length > 0) {
			for (const marker of markers) {
				while (
					listBases.length > 0 &&
					listBases[listBases.length - 1]! > marker.indent
				) {
					listBases.pop();
				}
				listBases.push(marker.indent + marker.width + 1);
				if (listBases.length > MAX_MARKDOWN_NESTING_DEPTH) {
					return {
						error: `Markdown list nesting exceeds ${MAX_MARKDOWN_NESTING_DEPTH} levels`,
						ignoredRanges
					};
				}
			}
			effectiveIndent = contentIndent;
		} else {
			while (
				listBases.length > 0 &&
				listBases[listBases.length - 1]! > contentIndent
			) {
				listBases.pop();
			}
			const base = listBases.length > 0 ? listBases[listBases.length - 1]! : 0;
			effectiveIndent = Math.max(0, contentIndent - base);
		}

		if (effectiveIndent <= 3 && contentStart < lineEnd) {
			const fenceChar = body[contentStart];
			if (fenceChar === '`' || fenceChar === '~') {
				let runEnd = contentStart;
				while (runEnd < lineEnd && body[runEnd] === fenceChar) runEnd += 1;
				const runLength = runEnd - contentStart;
				if (runLength >= 3) {
					let infoHasBacktick = false;
					if (fenceChar === '`') {
						for (let index = runEnd; index < lineEnd; index += 1) {
							if (body[index] === '`') {
								infoHasBacktick = true;
								break;
							}
						}
					}
					if (!infoHasBacktick) {
						fence = { char: fenceChar, len: runLength };
						addRange(lineStart, lineEndWithNewline);
						prevBlank = false;
						indentedCodeActive = false;
						lineStart = nextLineStart;
						continue;
					}
				}
			}
		}

		if (
			markers.length === 0 &&
			effectiveIndent >= 4 &&
			(prevBlank || indentedCodeActive)
		) {
			addRange(lineStart, lineEndWithNewline);
			indentedCodeActive = true;
			prevBlank = false;
			lineStart = nextLineStart;
			continue;
		}

		indentedCodeActive = false;
		prevBlank = false;
		lineStart = nextLineStart;
	}
	return scanMdxTagComplexity(body, ignoredRanges);
}

function computeLineStarts(text: string): number[] {
	const starts = [0];
	let cursor = 0;
	while (cursor < text.length) {
		const newline = text.indexOf('\n', cursor);
		if (newline < 0) break;
		starts.push(newline + 1);
		cursor = newline + 1;
	}
	return starts;
}

function lineNumberAtOffset(lineStarts: number[], offset: number): number {
	let low = 0;
	let high = lineStarts.length - 1;
	let line = 1;
	while (low <= high) {
		const mid = (low + high) >>> 1;
		if (lineStarts[mid]! <= offset) {
			line = mid + 1;
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}
	return line;
}

function collectNodeText(root: HtmlDomNode): string {
	const parts: string[] = [];
	const stack = [...(root.children ?? [])].reverse();
	while (stack.length > 0) {
		const node = stack.pop()!;
		if (node.type === 'text' && typeof node.data === 'string') {
			parts.push(node.data);
		}
		if (node.children && node.children.length > 0) {
			for (let index = node.children.length - 1; index >= 0; index -= 1) {
				stack.push(node.children[index]!);
			}
		}
	}
	return parts.join('').replace(/\s+/g, ' ').trim();
}

function parseRenderedHtml(
	html: string,
	auditHeadings: RenderMarkdownAuditHeading[]
): {
	headings: Array<{ depth: number; id: string }>;
	headingIds: Set<string>;
	links: Array<{ raw: string }>;
	firstH1: string;
} {
	const document = parseDocument(html, {
		withStartIndices: true,
		decodeEntities: true
	}) as unknown as HtmlDomNode;
	const headingIds = new Set<string>();
	const headings: Array<{ depth: number; id: string }> = [];
	const links: Array<{ raw: string }> = [];
	const stack = [...(document.children ?? [])].reverse();
	while (stack.length > 0) {
		const node = stack.pop()!;
		if (
			typeof node.name === 'string' &&
			Array.isArray(node.children)
		) {
			const name = node.name.toLowerCase();
			if (/^h[1-6]$/.test(name)) {
				const id = (node.attribs?.id ?? '').trim();
				if (id) {
					headingIds.add(id);
					headings.push({ depth: Number(name.slice(1)), id });
				}
			}
			if (name === 'a') {
				const href = (node.attribs?.href ?? '').trim();
				if (href) links.push({ raw: href });
			}
		}
		if (node.children && node.children.length > 0) {
			for (let index = node.children.length - 1; index >= 0; index -= 1) {
				stack.push(node.children[index]!);
			}
		}
	}
	const auditH1Ids = new Set(
		auditHeadings.filter((heading) => heading.depth === 1).map((heading) => heading.id)
	);
	let firstH1 = '';
	for (const child of document.children ?? []) {
		if (
			typeof child.name === 'string' &&
			child.name.toLowerCase() === 'h1' &&
			auditH1Ids.has((child.attribs?.id ?? '').trim())
		) {
			firstH1 = collectNodeText(child);
			break;
		}
	}
	return { headings, headingIds, links, firstH1 };
}

function findSourceTagContaining(body: string, index: number): number | null {
	let tagStart = -1;
	let searchFrom = index - 1;
	while (searchFrom >= 0 && index - searchFrom <= MAX_MDX_TAG_SCAN_CHARS) {
		const lt = body.lastIndexOf('<', searchFrom);
		if (lt < 0) break;
		const next = body[lt + 1];
		if (next && (/[A-Za-z/]/.test(next))) {
			let p = lt + 1;
			if (body[p] === '/') p += 1;
			if (body[p] && /[A-Za-z]/.test(body[p]!)) {
				let quote: string | null = null;
				const limit = Math.min(body.length, lt + MAX_MDX_TAG_SCAN_CHARS);
				let containsIndex = false;
				let closed = false;
				while (p < limit) {
					const ch = body[p]!;
					if (quote) {
						if (ch === quote) quote = null;
						p += 1;
						continue;
					}
					if (ch === '"' || ch === "'") {
						quote = ch;
						p += 1;
						continue;
					}
					if (ch === '>') {
						closed = true;
						if (p > index) containsIndex = true;
						break;
					}
					if (p === index) containsIndex = true;
					p += 1;
				}
				if (closed && containsIndex) {
					tagStart = lt;
					break;
				}
			}
		}
		searchFrom = lt - 1;
	}
	return tagStart >= 0 ? tagStart : null;
}

function expandSourceStart(
	body: string,
	index: number,
	_href: string
): { start: number; score: number } {
	const tagStart = findSourceTagContaining(body, index);
	if (tagStart !== null) return { start: tagStart, score: 3 };
	const wikiOpen = body.lastIndexOf('[[', index);
	if (wikiOpen >= 0 && index - wikiOpen <= 2048) {
		const wikiCloseBefore = body.lastIndexOf(']]', index);
		if (wikiCloseBefore < wikiOpen) return { start: wikiOpen, score: 3 };
	}
	const closeParen = body.lastIndexOf('](', index);
	if (closeParen >= 0 && index - closeParen <= 2048) {
		let inlineDestination = true;
		for (let cursor = closeParen + 2; cursor < index; cursor += 1) {
			const ch = body[cursor]!;
			if (ch === ')' || ch === '\n' || ch === '\r') {
				inlineDestination = false;
				break;
			}
		}
		if (inlineDestination) {
			const bracketOpen = body.lastIndexOf('[', closeParen - 1);
			if (bracketOpen >= 0 && closeParen - bracketOpen <= 2048) {
				return { start: bracketOpen, score: 2 };
			}
			return { start: closeParen, score: 2 };
		}
	}
	return { start: index, score: 1 };
}

function buildHrefVariants(href: string): string[] {
	const variants: string[] = [];
	const add = (value: string): void => {
		const trimmed = value.trim();
		if (trimmed && !variants.includes(trimmed)) variants.push(trimmed);
	};
	const raw = href.trim();
	if (!raw) return variants;
	add(raw);
	let decoded = raw;
	try {
		decoded = decodeURIComponent(raw);
	} catch {
		decoded = raw;
	}
	add(decoded);
	const sources = [raw, decoded];
	for (const source of sources) {
		const withoutHash = source.split('#')[0] ?? '';
		if (withoutHash) add(withoutHash);
		if (source.startsWith('/')) add(source.slice(1));
		const workspaceMatch = /^\/w\/[^/]+\/(.+)$/i.exec(source);
		if (workspaceMatch) {
			add(workspaceMatch[1]!);
			add(`/${workspaceMatch[1]!}`);
		}
	}
	if (raw.includes(' ')) add(raw.replace(/ /g, '%20'));
	if (decoded.includes(' ')) add(decoded.replace(/ /g, '%20'));
	if (raw.includes('&')) add(raw.replace(/&/g, '&amp;'));
	if (decoded.includes('&')) add(decoded.replace(/&/g, '&amp;'));
	return variants;
}

interface SourceLinkCandidate {
	start: number;
	line: number;
	score: number;
}

function findLinkCandidate(
	body: string,
	lowerBody: string,
	href: string,
	ignoredRanges: SourceRange[],
	lineStarts: number[],
	usedStarts: Set<number>
): SourceLinkCandidate | null {
	const variants = buildHrefVariants(href);
	let bestUnused: SourceLinkCandidate | null = null;
	let firstAny: SourceLinkCandidate | null = null;
	for (const variant of variants) {
		let from = 0;
		while (from <= body.length) {
			let index = body.indexOf(variant, from);
			if (index < 0 && lowerBody.length === body.length) {
				index = lowerBody.indexOf(variant.toLowerCase(), from);
			}
			if (index < 0) break;
			from = index + 1;
			if (isOffsetIgnored(index, ignoredRanges)) continue;
			const expanded = expandSourceStart(body, index, href);
			const candidate: SourceLinkCandidate = {
				start: expanded.start,
				line: lineNumberAtOffset(lineStarts, expanded.start),
				score: expanded.score
			};
			if (!firstAny || candidate.score > firstAny.score) firstAny = candidate;
			if (!usedStarts.has(candidate.start)) {
				if (!bestUnused || candidate.score > bestUnused.score) bestUnused = candidate;
			}
		}
	}
	return bestUnused ?? firstAny;
}

function assignSourceLinkLines(
	body: string,
	links: Array<{ raw: string }>,
	ignoredRanges: SourceRange[]
): DocLink[] {
	if (links.length === 0) return [];
	const lineStarts = computeLineStarts(body);
	const lowerBody = body.toLowerCase();
	const usedStarts = new Set<number>();
	const mapped: DocLink[] = [];
	for (const link of links) {
		const candidate = findLinkCandidate(
			body,
			lowerBody,
			link.raw,
			ignoredRanges,
			lineStarts,
			usedStarts
		);
		if (candidate) {
			usedStarts.add(candidate.start);
			mapped.push({ raw: link.raw, line: candidate.line });
		} else {
			mapped.push({ raw: link.raw, line: 1 });
		}
	}
	return mapped;
}

function estimateResultChars(result: DocAnalysisResult): number {
	if (!result.ok) return result.error.length;
	let chars = result.firstH1.length;
	for (const heading of result.headings) chars += heading.id.length + 8;
	for (const link of result.links) chars += link.raw.length + 8;
	return chars;
}

function rememberAnalysisResult(key: string, result: DocAnalysisResult): DocAnalysisResult {
	const chars = key.length + estimateResultChars(result);
	const existing = docAnalysisCache.get(key);
	if (existing) {
		docAnalysisCacheChars -= existing.chars;
		docAnalysisCache.delete(key);
	}
	docAnalysisCache.set(key, { result, chars });
	docAnalysisCacheChars += chars;
	while (
		docAnalysisCache.size > DOC_ANALYSIS_CACHE_ENTRIES ||
		docAnalysisCacheChars > DOC_ANALYSIS_CACHE_CHARS
	) {
		const oldest = docAnalysisCache.entries().next().value;
		if (!oldest) break;
		docAnalysisCache.delete(oldest[0]);
		docAnalysisCacheChars -= oldest[1].chars;
	}
	return result;
}

/** Render a doc body once with the production renderer and extract HTML data. */
function analyzeMarkdownBody(body: string): DocAnalysisResult {
	const cached = docAnalysisCache.get(body);
	if (cached) {
		docAnalysisCache.delete(body);
		docAnalysisCache.set(body, cached);
		return cached.result;
	}
	const guard = scanMarkdownComplexity(body);
	if (guard.error) {
		return rememberAnalysisResult(body, {
			ok: false,
			error: markdownParseErrorMessage(guard.error)
		});
	}
	let rendered: ReturnType<typeof renderMarkdownDocumentWithAudit>;
	try {
		rendered = renderMarkdownDocumentWithAudit(body);
	} catch (error) {
		return rememberAnalysisResult(body, {
			ok: false,
			error: markdownParseErrorMessage(error)
		});
	}
	try {
		const parsed = parseRenderedHtml(rendered.html, rendered.headings);
		const links = assignSourceLinkLines(body, parsed.links, guard.ignoredRanges);
		return rememberAnalysisResult(body, {
			ok: true,
			headings: parsed.headings,
			headingIds: parsed.headingIds,
			links,
			firstH1: parsed.firstH1
		});
	} catch (error) {
		return rememberAnalysisResult(body, {
			ok: false,
			error: markdownParseErrorMessage(error)
		});
	}
}


export function parseDocFile(filePath: string, content: string): ParsedDocFile {
	const parsed = parseMarkdownFrontmatter(filePath, content);
	const issues = [...parsed.issues];
	const schemaParsed = DOC_FRONTMATTER_SCHEMA.safeParse(parsed.frontmatter);
	let data: z.infer<typeof DOC_FRONTMATTER_SCHEMA> = {};
	if (!schemaParsed.success) {
		for (const zodIssue of schemaParsed.error.issues) {
			const where = zodIssue.path.length ? `${zodIssue.path.join('.')}: ` : '';
			issues.push(
				issue('invalid_frontmatter', filePath, `${where}${zodIssue.message}`)
			);
		}
	} else {
		data = schemaParsed.data;
	}
	const analysis = analyzeMarkdownBody(parsed.body);
	let title = data.title?.trim() ?? '';
	const analysisFailed = !analysis.ok;
	if (analysisFailed) {
		issues.push(issue('invalid_markdown', filePath, analysis.error));
	} else if (!title) {
		title = analysis.firstH1;
	}
	if (!title && !analysisFailed) {
		issues.push(
			issue(
				'invalid_frontmatter',
				filePath,
				'Missing title (frontmatter title or a top-level H1 heading is required)'
			)
		);
	}
	const tagsParsed = tagListSchema.safeParse(data.tags ?? []);
	if (!tagsParsed.success) {
		issues.push(issue('invalid_frontmatter', filePath, 'Invalid tags list'));
	}
	const publishState = data.publishState ?? data.status ?? 'published';
	const metadata: NormalizedDocMetadata | null =
		issues.length === 0 && title
			? {
					frontmatter: schemaParsed.success ? (parsed.frontmatter as Record<string, unknown>) : {},
					body: parsed.body,
					title,
					description: data.description ?? '',
					icon: data.icon ?? '',
					tags: tagsParsed.success ? tagsParsed.data : [],
					publishState,
					...(data.visibility ? { visibility: data.visibility } : {}),
					...(data.openapi ? { openapi: data.openapi } : {})
				}
			: null;
	return {
		frontmatter: parsed.frontmatter,
		body: parsed.body,
		metadata,
		issues
	};
}

function validateExternalLink(raw: string): { ok: boolean; message?: string } {
	const trimmed = raw.trim();
	if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
		return { ok: false, message: 'External URL contains whitespace or control characters' };
	}
	if (/^(?:mailto|tel):/i.test(trimmed)) {
		const body = trimmed.slice(trimmed.indexOf(':') + 1).trim();
		return body
			? { ok: true }
			: { ok: false, message: 'External URL is missing an address' };
	}
	if (/^https?:/i.test(trimmed)) {
		try {
			const parsed = new URL(trimmed);
			if (
				(parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
				!parsed.hostname
			) {
				return { ok: false, message: 'External URL must be an absolute http(s) URL' };
			}
			return { ok: true };
		} catch {
			return { ok: false, message: 'Invalid external URL format' };
		}
	}
	return { ok: false, message: `Unsupported URL scheme in "${trimmed}"` };
}

function isSiteRouteLink(target: string): boolean {
	return (
		target.startsWith('/_') ||
		/^\/(?:llms\.txt|llms-full\.txt|skill\.md|sitemap\.xml|robots\.txt|favicon\.svg)(?:[?#]|$)/i.test(
			target
		)
	);
}

function checkResolvedAnchor(
	pagePath: string | null,
	anchor: string,
	headingsByPage: Map<string, Set<string>>
): boolean {
	if (!anchor) return true;
	if (!pagePath) return false;
	const headings = headingsByPage.get(pagePath);
	if (!headings) return true;
	return headings.has(anchor);
}

function checkInternalLinkTarget(
	rawTarget: string,
	currentPagePath: string | null,
	knownPagePaths: Set<string>,
	headingsByPage: Map<string, Set<string>>
): boolean {
	let target = rawTarget.trim();
	if (!target) return true;
	try {
		target = decodeURIComponent(target);
	} catch {
		return false;
	}
	target = target.replace(/\\/g, '/');
	if (/^\/\//.test(target)) return false;
	const hashIndex = target.indexOf('#');
	const rawAnchor = hashIndex >= 0 ? target.slice(hashIndex + 1).trim() : '';
	let decodedAnchor = rawAnchor;
	try {
		decodedAnchor = decodeURIComponent(rawAnchor);
	} catch {
		return false;
	}
	const pathWithQuery = hashIndex >= 0 ? target.slice(0, hashIndex) : target;
	const pathOnly = pathWithQuery.split('?')[0]!;
	if (!pathOnly) {
		return checkResolvedAnchor(currentPagePath, decodedAnchor, headingsByPage);
	}
	if (/^\/w\/[^/]+\/(.+)$/i.test(pathOnly)) {
		const match = /^\/w\/[^/]+\/(.+)$/i.exec(pathOnly)!;
		const page = normalizePagePath(match[1]!.replace(/\.(?:md|mdx)$/i, ''));
		if (!page || !knownPagePaths.has(page)) return false;
		return checkResolvedAnchor(page, decodedAnchor, headingsByPage);
	}
	if (pathOnly.startsWith('/')) {
		if (isSiteRouteLink(pathOnly)) return true;
		const page = normalizePagePath(pathOnly.replace(/\.(?:md|mdx)$/i, ''));
		if (!page || !knownPagePaths.has(page)) return false;
		return checkResolvedAnchor(page, decodedAnchor, headingsByPage);
	}
	// Relative links always resolve against the current page directory.
	const normalizedPathOnly = pathOnly.replace(/\.(?:md|mdx)$/i, '');
	const baseDir = (currentPagePath ?? '').split('/').slice(0, -1).join('/');
	const resolved = path.posix.normalize(
		baseDir ? `${baseDir}/${normalizedPathOnly}` : normalizedPathOnly
	);
	if (!resolved || resolved === '.' || resolved.startsWith('../') || resolved.startsWith('/')) {
		return false;
	}
	const page = normalizePagePath(resolved);
	if (!page || isReservedPath(page) || !knownPagePaths.has(page)) return false;
	return checkResolvedAnchor(page, decodedAnchor, headingsByPage);
}

export function validateManifestOpenApiContent(manifest: DocsManifest): string[] {
	const issues: string[] = [];
	const validateOpenApiSource = (label: string, source: unknown) => {
		if (source === undefined || source === null) return;
		if (
			Array.isArray(source) ||
			(typeof source !== 'string' && typeof source !== 'object')
		) {
			issues.push(`${label}: OpenAPI content must be a string or object`);
			return;
		}
		if (typeof source === 'string' && !source.trim()) {
			issues.push(`${label}: OpenAPI content must not be empty`);
			return;
		}
		try {
			parseOpenApiDocument(source as string | Record<string, unknown>);
		} catch (error) {
			issues.push(
				`${label}: ${error instanceof Error ? error.message : 'invalid OpenAPI document'}`
			);
		}
	};
	validateOpenApiSource('OpenAPI content', manifest.openapi?.content ?? manifest.openapi?.spec);
	for (const [name, source] of Object.entries(manifest.openapi?.sources ?? {})) {
		validateOpenApiSource(`OpenAPI source "${name}"`, source.content ?? source.spec);
	}
	return issues;
}

export function validateManifestPageReferences(
	manifest: DocsManifest,
	knownPagePaths: Iterable<string>
): string[] {
	const known = new Set<string>();
	for (const pagePath of knownPagePaths) {
		const normalized = normalizePagePath(pagePath);
		if (normalized) known.add(normalized);
	}
	const issues: string[] = [];
	for (const group of getManifestNavGroups(manifest)) {
		for (const page of group.pages) {
			if (!known.has(page.path)) {
				issues.push(`Manifest navigation group "${group.title}" references missing page "${page.path}"`);
			}
		}
	}
	if (manifest.openapi?.page && !known.has(manifest.openapi.page)) {
		issues.push(`Manifest openapi.page references missing page "${manifest.openapi.page}"`);
	}
	return issues;
}

function validateManifestContent(
	filePath: string,
	content: string,
	issues: DocsValidationIssue[],
	knownPagePaths: Set<string>,
	checkPageReferences = true
): DocsManifest | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch (error) {
		issues.push(
			issue(
				'invalid_manifest',
				filePath,
				`Invalid docs.json JSON: ${error instanceof Error ? error.message : 'parse failed'}`
			)
		);
		return null;
	}
	const result = parseDocsManifest(parsed);
	if (!result.success) {
		for (const message of result.issues) {
			issues.push(issue('invalid_manifest', filePath, message));
		}
		return null;
	}
	const manifest = result.data;
	for (const message of validateManifestOpenApiContent(manifest)) {
		issues.push(issue('invalid_openapi', filePath, message));
	}
	if (checkPageReferences) {
		for (const message of validateManifestPageReferences(manifest, knownPagePaths)) {
			issues.push(issue('invalid_manifest', filePath, message));
		}
	}
	return manifest;
}

function sortIssues(issues: DocsValidationIssue[]): DocsValidationIssue[] {
	const unique = new Map<string, DocsValidationIssue>();
	for (const item of issues) {
		const key = `${item.path}\u0000${item.line ?? 0}\u0000${item.code}\u0000${item.message}`;
		if (!unique.has(key)) unique.set(key, item);
	}
	return [...unique.values()].sort(
		(a, b) =>
			a.path.localeCompare(b.path) ||
			(a.line ?? 0) - (b.line ?? 0) ||
			a.code.localeCompare(b.code) ||
			a.message.localeCompare(b.message)
	);
}

/** Deterministically validate a set of docs files (frontmatter, links, manifest, OpenAPI). */
export function validateDocsSet(
	files: DocsValidationFile[],
	options: DocsValidationOptions = {}
): DocsValidationResult {
	const docsRoot = normalizeDocsRoot(options.docsRoot);
	const issues: DocsValidationIssue[] = [];
	const normalizedFiles: Array<{ path: string; content: string }> = [];
	for (const file of files) {
		const normalized = normalizeDocsInputPath(file.path);
		if (!normalized) {
			issues.push(issue('invalid_path', file.path, 'Unsafe or invalid docs file path'));
			continue;
		}
		normalizedFiles.push({ path: normalized, content: file.content });
	}
	const knownPagePaths = new Set<string>();
	const mappedPathOwners = new Map<string, string>();
	for (const file of normalizedFiles) {
		if (!isMarkdownDocPath(file.path)) continue;
		const pagePath = mapDocsFilePathToPagePath(file.path, docsRoot);
		if (!pagePath) {
			if (docsRoot && !file.path.startsWith(`${docsRoot}/`)) {
				// Markdown files outside docsRoot are simply not part of the docs page set.
				continue;
			}
			issues.push(
				issue('invalid_path', file.path, 'Markdown file does not map to a safe wiki page path')
			);
			continue;
		}
		const existingOwner = mappedPathOwners.get(pagePath);
		if (existingOwner) {
			issues.push(
				issue(
					'duplicate_page_path',
					file.path,
					`Duplicate docs page path "${pagePath}" (already provided by ${existingOwner})`
				)
			);
		}
		mappedPathOwners.set(pagePath, file.path);
		knownPagePaths.add(pagePath);
	}
	for (const existing of options.existingPagePaths ?? []) {
		const normalized = normalizePagePath(existing);
		if (normalized) knownPagePaths.add(normalized);
	}

	const manifestCandidates = [
		options.manifestPath ? normalizeDocsInputPath(options.manifestPath) : null,
		docsRoot ? `${docsRoot}/docs.json` : 'docs.json',
		'docs.json'
	].filter((candidate): candidate is string => Boolean(candidate));
	const manifestFiles = normalizedFiles.filter((file) =>
		manifestCandidates.some((candidate) => candidate === file.path)
	);
	const manifestFile = manifestFiles.length === 1 ? manifestFiles[0]! : null;
	let manifestPath: string | null = null;
	if (manifestFiles.length > 1) {
		const ambiguousPaths = manifestFiles.map((file) => file.path).sort();
		for (const manifestCandidate of manifestFiles) {
			issues.push(
				issue(
					'invalid_manifest',
					manifestCandidate.path,
					`Ambiguous docs.json manifest candidates in one validation set: ${ambiguousPaths.join(', ')}`
				)
			);
		}
	} else if (manifestFile) {
		manifestPath = manifestFile.path;
		validateManifestContent(
			manifestFile.path,
			manifestFile.content,
			issues,
			knownPagePaths,
			options.validateManifestPageReferences !== false
		);
	}

	const analyzedDocs = new Map<
		string,
		{
			markdown: ParsedDocMarkdown;
			doc: ParsedDocFile;
			analysis: DocAnalysisResult;
			frontmatterLineOffset: number;
		}
	>();
	const openApiFiles: string[] = [];
	for (const file of normalizedFiles) {
		if (isMarkdownDocPath(file.path)) {
			if (docsRoot && !file.path.startsWith(`${docsRoot}/`)) continue;
			const markdown = parseMarkdownFrontmatter(file.path, file.content);
			let doc: ParsedDocFile;
			try {
				doc = parseDocFile(file.path, file.content);
			} catch (error) {
				issues.push(issue('invalid_markdown', file.path, markdownParseErrorMessage(error)));
				continue;
			}
			for (const item of doc.issues) issues.push(item);
			const analysis = analyzeMarkdownBody(markdown.body);
			const prefixLength = Math.max(0, file.content.length - markdown.body.length);
			let frontmatterLineOffset = 0;
			for (let index = 0; index < prefixLength; index += 1) {
				if (file.content[index] === '\n') frontmatterLineOffset += 1;
			}
			analyzedDocs.set(file.path, {
				markdown,
				doc,
				analysis,
				frontmatterLineOffset
			});
			continue;
		}
		if (docsRoot && !file.path.startsWith(`${docsRoot}/`)) continue;
		if (!isOpenApiSpecPath(file.path, file.content)) continue;
		try {
			parseOpenApiDocument(file.content);
			openApiFiles.push(file.path);
		} catch (error) {
			issues.push(
				issue(
					'invalid_openapi',
					file.path,
					error instanceof Error ? error.message : 'Invalid OpenAPI document'
				)
			);
		}
	}

	const headingsByPage = new Map<string, Set<string>>();
	for (const [filePath, entry] of analyzedDocs) {
		if (!entry.analysis.ok) continue;
		const pagePath = mapDocsFilePathToPagePath(filePath, docsRoot);
		if (pagePath) headingsByPage.set(pagePath, entry.analysis.headingIds);
	}

	for (const [filePath, entry] of analyzedDocs) {
		if (!entry.analysis.ok) continue;
		const currentPagePath = mapDocsFilePathToPagePath(filePath, docsRoot);
		for (const link of entry.analysis.links) {
			const raw = link.raw;
			if (!raw) continue;
			const sourceLine = link.line + entry.frontmatterLineOffset;
			if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
				const checked = validateExternalLink(raw);
				if (!checked.ok) {
					issues.push(
						issue(
							'invalid_link',
							filePath,
							checked.message ?? 'Invalid external URL',
							sourceLine
						)
					);
				}
				continue;
			}
			if (
				!checkInternalLinkTarget(
					raw,
					currentPagePath,
					knownPagePaths,
					headingsByPage
				)
			) {
				issues.push(
					issue(
						'dead_link',
						filePath,
						`Internal link target not found: "${raw}"`,
						sourceLine
					)
				);
			}
		}
	}

	const sorted = sortIssues(issues);
	return {
		ok: sorted.length === 0,
		filesChecked: normalizedFiles.length,
		manifestPath,
		openApiFiles: [...new Set(openApiFiles)].sort(),
		issues: sorted,
		errorCount: sorted.length
	};
}

export function formatDocsValidationReport(
	result: DocsValidationResult,
	format: 'text' | 'json' = 'text'
): string {
	if (format === 'json') return JSON.stringify(result, null, 2);
	const lines: string[] = [];
	lines.push(
		`docs validation: ${result.ok ? 'PASS' : 'FAIL'} (${result.filesChecked} files checked, ${result.errorCount} errors)`
	);
	if (result.manifestPath) lines.push(`manifest: ${result.manifestPath}`);
	if (result.openApiFiles.length > 0) {
		lines.push(`openapi: ${result.openApiFiles.join(', ')}`);
	}
	for (const item of result.issues) {
		const location = item.line ? `${item.path}:${item.line}` : item.path;
		lines.push(`- [${item.code}] ${location}: ${item.message}`);
	}
	return lines.join('\n');
}
