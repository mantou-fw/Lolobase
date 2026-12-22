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
import { findMarkdownProtectedRanges } from './markdown-components.js';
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

// Opening delimiter is anchored to column 0 of the file (no /m flag); the
// closing delimiter must start a later line. The empty frontmatter branch is
// tried first so a later `---` horizontal rule cannot swallow the document.
const FRONTMATTER_RE =
	/^---[ \t]*\r?\n(?:---[ \t]*(?:\r?\n|$)|([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$))/;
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
const MAX_RAW_BACKTICK_COUNT = 10_000;
const MAX_RAW_ANGLE_BRACKET_COUNT = 10_000;
const MAX_RAW_SQUARE_BRACKET_COUNT = 20_000;
const MAX_LINE_LEADING_WHITESPACE = 128;
const MAX_LINE_BLOCKQUOTE_DEPTH = 64;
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
	line: number | null;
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

function validateMarkdownPrecheck(body: string): string | null {
	if (body.length > MAX_VALIDATED_MARKDOWN_CHARS) {
		return `Markdown document is too large to validate (${body.length} characters exceeds ${MAX_VALIDATED_MARKDOWN_CHARS})`;
	}
	const length = body.length;
	let lineStart = 0;
	while (lineStart <= length) {
		const newline = body.indexOf('\n', lineStart);
		const lineEnd = newline < 0 ? length : newline;
		let cursor = lineStart;
		let indentation = 0;
		while (cursor < lineEnd && (body[cursor] === ' ' || body[cursor] === '\t')) {
			indentation += body[cursor] === '\t' ? 4 : 1;
			if (indentation > MAX_LINE_LEADING_WHITESPACE) {
				return `Markdown indentation exceeds ${MAX_LINE_LEADING_WHITESPACE} columns`;
			}
			cursor += 1;
		}
		let blockquoteDepth = 0;
		while (blockquoteDepth <= MAX_LINE_BLOCKQUOTE_DEPTH) {
			let next = cursor;
			while (next < lineEnd && (body[next] === ' ' || body[next] === '\t')) next += 1;
			if (next < lineEnd && body[next] === '>') {
				blockquoteDepth += 1;
				cursor = next + 1;
				if (cursor < lineEnd && (body[cursor] === ' ' || body[cursor] === '\t')) cursor += 1;
			} else {
				break;
			}
		}
		if (blockquoteDepth > MAX_LINE_BLOCKQUOTE_DEPTH) {
			return `Markdown blockquote nesting exceeds ${MAX_LINE_BLOCKQUOTE_DEPTH} levels`;
		}
		if (newline < 0) break;
		lineStart = newline + 1;
	}
	let backticks = 0;
	let angleBrackets = 0;
	let squareBrackets = 0;
	for (let index = 0; index < length; index += 1) {
		const code = body.charCodeAt(index);
		if (code === 96) {
			backticks += 1;
			if (backticks > MAX_RAW_BACKTICK_COUNT) {
				return `Markdown raw backtick count exceeds ${MAX_RAW_BACKTICK_COUNT}`;
			}
		} else if (code === 60) {
			angleBrackets += 1;
			if (angleBrackets > MAX_RAW_ANGLE_BRACKET_COUNT) {
				return `Markdown raw "<" count exceeds ${MAX_RAW_ANGLE_BRACKET_COUNT}`;
			}
		} else if (code === 91) {
			squareBrackets += 1;
			if (squareBrackets > MAX_RAW_SQUARE_BRACKET_COUNT) {
				return `Markdown raw "[" count exceeds ${MAX_RAW_SQUARE_BRACKET_COUNT}`;
			}
		}
	}
	return null;
}

function decodeHtmlEntities(value: string): string {
	const named: Record<string, string> = {
		amp: '&',
		lt: '<',
		gt: '>',
		quot: '"',
		apos: "'",
		nbsp: '\u00a0',
		sol: '/',
		bsol: '\\',
		period: '.',
		comma: ',',
		colon: ':',
		semi: ';',
		excl: '!',
		quest: '?',
		num: '#',
		percnt: '%',
		lpar: '(',
		rpar: ')',
		lsqb: '[',
		rsqb: ']',
		lcub: '{',
		rcub: '}',
		commat: '@',
		lowbar: '_',
		hyphen: '-',
		plus: '+',
		equals: '=',
		dollar: '$',
		ast: '*',
		vert: '|',
		tilde: '~'
	};
	return value.replace(
		/&(?:#(\d+)|#x([0-9a-f]+)|([a-z][a-z0-9]+));?/gi,
		(full, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
			if (decimal) {
				const point = Number.parseInt(decimal, 10);
				try {
					return Number.isFinite(point) ? String.fromCodePoint(point) : full;
				} catch {
					return full;
				}
			}
			if (hex) {
				const point = Number.parseInt(hex, 16);
				try {
					return Number.isFinite(point) ? String.fromCodePoint(point) : full;
				} catch {
					return full;
				}
			}
			if (name) return named[name.toLowerCase()] ?? full;
			return full;
		}
	);
}

function canonicalizeHref(raw: string): string {
	let value = decodeHtmlEntities(raw.trim());
	value = value.replace(/\\([\\`*_{}\[\]()#+\-.!>~|&])/g, '$1');
	try {
		value = decodeURIComponent(value);
	} catch {
		// Keep the escaped value when percent decoding fails.
	}
	return value.trim();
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
		if (typeof node.name === 'string' && Array.isArray(node.children)) {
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
	const auditH1ByText = new Map<string, string>();
	for (const heading of auditHeadings) {
		if (heading.depth !== 1 || heading.topLevel === false) continue;
		const text = decodeHtmlEntities(heading.text).replace(/\s+/g, ' ').trim();
		auditH1ByText.set(`${heading.id}\u0000${text}`, text);
	}
	let firstH1 = '';
	for (const child of document.children ?? []) {
		if (
			typeof child.name !== 'string' ||
			child.name.toLowerCase() !== 'h1' ||
			!Array.isArray(child.children)
		) {
			continue;
		}
		const id = (child.attribs?.id ?? '').trim();
		if (!id) continue;
		const domText = collectNodeText(child);
		const auditText = auditH1ByText.get(`${id}\u0000${domText}`);
		if (auditText !== undefined) {
			firstH1 = auditText;
			break;
		}
	}
	return { headings, headingIds, links, firstH1 };
}

function isEscapedAt(body: string, index: number): boolean {
	let backslashes = 0;
	for (let cursor = index - 1; cursor >= 0 && body[cursor] === '\\'; cursor -= 1) {
		backslashes += 1;
	}
	return backslashes % 2 === 1;
}

function parseHtmlAttributesLoose(raw: string): Map<string, string> {
	const attributes = new Map<string, string>();
	let cursor = 0;
	while (cursor < raw.length) {
		while (cursor < raw.length && /\s/.test(raw[cursor]!)) cursor += 1;
		if (cursor >= raw.length) break;
		const nameStart = cursor;
		while (cursor < raw.length && !/[\s=/>]/.test(raw[cursor]!)) cursor += 1;
		const name = raw.slice(nameStart, cursor).toLowerCase();
		if (!name) {
			cursor += 1;
			continue;
		}
		while (cursor < raw.length && /\s/.test(raw[cursor]!)) cursor += 1;
		let value = '';
		if (raw[cursor] === '=') {
			cursor += 1;
			while (cursor < raw.length && /\s/.test(raw[cursor]!)) cursor += 1;
			const quote = raw[cursor];
			if (quote === '"' || quote === "'") {
				cursor += 1;
				const valueStart = cursor;
				while (cursor < raw.length && raw[cursor] !== quote) cursor += 1;
				value = raw.slice(valueStart, cursor);
				if (cursor < raw.length) cursor += 1;
			} else {
				const valueStart = cursor;
				while (cursor < raw.length && !/[\s>]/.test(raw[cursor]!)) cursor += 1;
				value = raw.slice(valueStart, cursor);
			}
		}
		if (!attributes.has(name)) attributes.set(name, value);
	}
	return attributes;
}

interface SourceCandidate {
	start: number;
	line: number;
}

function preIndexSourceLinkCandidates(body: string): Map<string, SourceCandidate[]> {
	const lineStarts = computeLineStarts(body);
	const protectedRanges = findMarkdownProtectedRanges(body);
	const byKey = new Map<string, SourceCandidate[]>();
	const add = (start: number, rawDestination: string): void => {
		const key = canonicalizeHref(rawDestination);
		if (!key) return;
		const candidate: SourceCandidate = {
			start,
			line: lineNumberAtOffset(lineStarts, start)
		};
		const queue = byKey.get(key);
		if (queue) queue.push(candidate);
		else byKey.set(key, [candidate]);
	};

	const bracketPairs = new Map<number, number>();
	const bracketStack: number[] = [];
	const parenOpenToClose = new Map<number, number>();
	const parenStack: number[] = [];
	let cursor = 0;
	let protectedIndex = 0;
	while (cursor < body.length) {
		while (
			protectedIndex < protectedRanges.length &&
			protectedRanges[protectedIndex]!.end <= cursor
		) {
			protectedIndex += 1;
		}
		const protectedRange = protectedRanges[protectedIndex];
		if (
			protectedRange &&
			cursor >= protectedRange.start &&
			cursor < protectedRange.end
		) {
			cursor = protectedRange.end;
			continue;
		}
		const ch = body[cursor]!;
		if (ch === '\\') {
			cursor += 2;
			continue;
		}
		if (ch === '[') bracketStack.push(cursor);
		else if (ch === ']') {
			const open = bracketStack.pop();
			if (open !== undefined) bracketPairs.set(cursor, open);
		} else if (ch === '(') parenStack.push(cursor);
		else if (ch === ')') {
			const open = parenStack.pop();
			if (open !== undefined) parenOpenToClose.set(open, cursor);
		}
		cursor += 1;
	}

	for (const [close, open] of bracketPairs) {
		if (body[close + 1] !== '(') continue;
		if (open > 0 && body[open - 1] === '!' && !isEscapedAt(body, open - 1)) continue;
		const openParen = close + 1;
		const closeParen = parenOpenToClose.get(openParen);
		if (closeParen === undefined) continue;
		const rawInside = body.slice(openParen + 1, closeParen).trim();
		if (!rawInside) continue;
		let destination = '';
		if (rawInside.startsWith('<')) {
			const end = rawInside.indexOf('>');
			if (end < 0) continue;
			destination = rawInside.slice(1, end);
		} else {
			let tokenEnd = 0;
			while (tokenEnd < rawInside.length && !/\s/.test(rawInside[tokenEnd]!)) tokenEnd += 1;
			destination = rawInside.slice(0, tokenEnd);
		}
		if (destination) add(open, destination);
	}

	cursor = 0;
	protectedIndex = 0;
	while (cursor < body.length) {
		while (
			protectedIndex < protectedRanges.length &&
			protectedRanges[protectedIndex]!.end <= cursor
		) {
			protectedIndex += 1;
		}
		const protectedRange = protectedRanges[protectedIndex];
		if (
			protectedRange &&
			cursor >= protectedRange.start &&
			cursor < protectedRange.end
		) {
			cursor = protectedRange.end;
			continue;
		}
		const ch = body[cursor]!;
		if (ch === '\\') {
			cursor += 2;
			continue;
		}
		if (ch === '[' && body[cursor + 1] === '[') {
			const close = body.indexOf(']]', cursor + 2);
			if (close < 0) {
				cursor += 2;
				continue;
			}
			const inner = body.slice(cursor + 2, close);
			const rawTarget = (inner.split('|')[0] ?? '')
				.split('#')[0]!
				.split('?')[0]!
				.trim();
			if (
				rawTarget &&
				!/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(rawTarget) &&
				!rawTarget.startsWith('/_')
			) {
				const normalized = normalizePagePath(rawTarget);
				if (normalized && !isReservedPath(normalized)) add(cursor, `/${normalized}`);
			}
			cursor = close + 2;
			continue;
		}
		cursor += 1;
	}

	let tagCursor = 0;
	protectedIndex = 0;
	while (tagCursor < body.length) {
		const lt = body.indexOf('<', tagCursor);
		if (lt < 0) break;
		while (
			protectedIndex < protectedRanges.length &&
			protectedRanges[protectedIndex]!.end <= lt
		) {
			protectedIndex += 1;
		}
		const protectedRange = protectedRanges[protectedIndex];
		if (protectedRange && lt >= protectedRange.start && lt < protectedRange.end) {
			tagCursor = protectedRange.end;
			continue;
		}
		if (body.startsWith('<!--', lt)) {
			const close = body.indexOf('-->', lt + 4);
			tagCursor = close < 0 ? body.length : close + 3;
			continue;
		}
		if (body.startsWith('<![CDATA[', lt)) {
			const close = body.indexOf(']]>', lt + 9);
			tagCursor = close < 0 ? body.length : close + 3;
			continue;
		}
		const first = body[lt + 1];
		if (!first || !/[A-Za-z]/.test(first)) {
			tagCursor = lt + 1;
			continue;
		}
		let scan = lt + 1;
		while (scan < body.length && /[A-Za-z0-9:-]/.test(body[scan]!)) scan += 1;
		const tagName = body.slice(lt + 1, scan);
		const attrStart = scan;
		let quote: string | null = null;
		let gt = -1;
		let resumeAt = lt + 1;
		while (scan < body.length) {
			const ch = body[scan]!;
			if (quote) {
				if (ch === quote) quote = null;
				scan += 1;
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
				scan += 1;
				continue;
			}
			if (ch === '<') {
				resumeAt = scan;
				break;
			}
			if (ch === '>') {
				gt = scan;
				break;
			}
			scan += 1;
		}
		if (gt < 0) {
			tagCursor = resumeAt > lt ? resumeAt : body.length;
			continue;
		}
		if (tagName === 'a' || tagName === 'Card') {
			const attributes = parseHtmlAttributesLoose(body.slice(attrStart, gt));
			const value =
				tagName === 'a'
					? attributes.get('href') ?? ''
					: attributes.get('href') ?? attributes.get('url') ?? '';
			if (value) add(lt, value);
		}
		tagCursor = gt + 1;
	}

	let lineStart = 0;
	protectedIndex = 0;
	while (lineStart < body.length) {
		while (
			protectedIndex < protectedRanges.length &&
			protectedRanges[protectedIndex]!.end <= lineStart
		) {
			protectedIndex += 1;
		}
		const protectedRange = protectedRanges[protectedIndex];
		if (
			protectedRange &&
			lineStart >= protectedRange.start &&
			lineStart < protectedRange.end
		) {
			const nextNewline = body.indexOf('\n', lineStart);
			if (nextNewline < 0) break;
			lineStart = nextNewline + 1;
			continue;
		}
		const newline = body.indexOf('\n', lineStart);
		const lineEnd = newline < 0 ? body.length : newline;
		let p = lineStart;
		while (p < lineEnd && (body[p] === ' ' || body[p] === '\t')) p += 1;
		while (p < lineEnd && body[p] === '>') {
			p += 1;
			if (p < lineEnd && (body[p] === ' ' || body[p] === '\t')) p += 1;
			while (p < lineEnd && (body[p] === ' ' || body[p] === '\t')) p += 1;
		}
		if (p < lineEnd && body[p] === '[' && body[p + 1] !== '[') {
			const close = body.indexOf(']', p + 1);
			if (close > p && close < lineEnd && body[close + 1] === ':') {
				let q = close + 2;
				while (q < lineEnd && (body[q] === ' ' || body[q] === '\t')) q += 1;
				if (q < lineEnd) {
					let destination = '';
					if (body[q] === '<') {
						const end = body.indexOf('>', q + 1);
						if (end > q && end < lineEnd) destination = body.slice(q + 1, end);
					} else {
						const destStart = q;
						while (q < lineEnd && !/\s/.test(body[q]!)) q += 1;
						destination = body.slice(destStart, q);
					}
					if (destination) add(p, destination);
				}
			}
		}
		if (newline < 0) break;
		lineStart = newline + 1;
	}

	for (const queue of byKey.values()) {
		queue.sort((left, right) => left.start - right.start);
	}
	return byKey;
}

function assignSourceLinkLines(
	body: string,
	links: Array<{ raw: string }>
): DocLink[] {
	if (links.length === 0) return [];
	const index = preIndexSourceLinkCandidates(body);
	const consumed = new Map<string, number>();
	const mapped: DocLink[] = [];
	for (const link of links) {
		const key = canonicalizeHref(link.raw);
		const queue = index.get(key);
		const next = consumed.get(key) ?? 0;
		if (queue && next < queue.length) {
			const candidate = queue[next]!;
			consumed.set(key, next + 1);
			mapped.push({ raw: link.raw, line: candidate.line });
		} else {
			mapped.push({ raw: link.raw, line: null });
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
	const precheckError = validateMarkdownPrecheck(body);
	if (precheckError) {
		return rememberAnalysisResult(body, {
			ok: false,
			error: markdownParseErrorMessage(precheckError)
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
	if (rendered.complexityError) {
		return rememberAnalysisResult(body, {
			ok: false,
			error: markdownParseErrorMessage(rendered.complexityError)
		});
	}
	try {
		const parsed = parseRenderedHtml(rendered.html, rendered.headings);
		const links = assignSourceLinkLines(body, parsed.links);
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
			const sourceLine =
				link.line === null ? undefined : link.line + entry.frontmatterLineOffset;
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
