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
import { renderMarkdownDocument } from './markdown.service.js';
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

const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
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
	html: string;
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

const docAnalysisCache = new Map<string, { result: DocAnalysisResult; chars: number }>();
let docAnalysisCacheChars = 0;

function markdownParseErrorMessage(error: unknown): string {
	const detail =
		error instanceof Error && error.message
			? error.message
			: typeof error === 'string'
				? error
				: 'parse failed';
	return `Unable to parse Markdown structure: ${detail}`;
}

function guardMdxLine(
	line: string,
	state: { depth: number; tags: number }
): string | null {
	let cursor = 0;
	while (cursor < line.length) {
		const next = line.indexOf('<', cursor);
		if (next < 0) return null;
		let scan = next + 1;
		if (line[scan] === '/') scan += 1;
		if (!line[scan] || !/[A-Z]/.test(line[scan]!)) {
			cursor = next + 1;
			continue;
		}
		const nameStart = scan;
		while (scan < line.length && /[A-Za-z0-9]/.test(line[scan]!)) scan += 1;
		const name = line.slice(nameStart, scan);
		let quote: string | null = null;
		let closed = false;
		let selfClosing = false;
		while (scan < line.length) {
			const ch = line[scan]!;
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
			if (ch === '>') {
				selfClosing = /\/\s*$/.test(line.slice(nameStart, scan));
				scan += 1;
				closed = true;
				break;
			}
			scan += 1;
		}
		if (!closed) {
			cursor = next + 1;
			continue;
		}
		if (!name || !/^[A-Z]/.test(name)) {
			cursor = scan;
			continue;
		}
		state.tags += 1;
		if (state.tags > MAX_MDX_TAG_COUNT) {
			return `Markdown component usage exceeds ${MAX_MDX_TAG_COUNT} tags`;
		}
		const closing = line[next + 1] === '/';
		if (!selfClosing) {
			if (closing) {
				state.depth = Math.max(0, state.depth - 1);
			} else {
				state.depth += 1;
				if (state.depth > MAX_MARKDOWN_NESTING_DEPTH) {
					return `Markdown component nesting exceeds ${MAX_MARKDOWN_NESTING_DEPTH} levels`;
				}
			}
		}
		cursor = scan;
	}
	return null;
}

function guardLineDepth(line: string): string | null {
	let columns = 0;
	let cursor = 0;
	while (cursor < line.length) {
		const ch = line[cursor]!;
		if (ch === ' ') columns += 1;
		else if (ch === '\t') columns += 4;
		else break;
		cursor += 1;
		if (columns > MAX_MARKDOWN_INDENT_COLUMNS) {
			return `Markdown indentation exceeds ${MAX_MARKDOWN_INDENT_COLUMNS} columns`;
		}
	}
	// Count leading blockquote markers without scanning the entire long line.
	let quoteCursor = 0;
	let quoteDepth = 0;
	while (quoteDepth <= MAX_MARKDOWN_NESTING_DEPTH) {
		while (line[quoteCursor] === ' ' || line[quoteCursor] === '\t') quoteCursor += 1;
		if (line[quoteCursor] !== '>') break;
		quoteDepth += 1;
		quoteCursor += 1;
		if (line[quoteCursor] === ' ' || line[quoteCursor] === '\t') quoteCursor += 1;
	}
	if (quoteDepth > MAX_MARKDOWN_NESTING_DEPTH) {
		return `Markdown blockquote nesting exceeds ${MAX_MARKDOWN_NESTING_DEPTH} levels`;
	}
	// Count repeated nested list markers on the same line.
	let listCursor = 0;
	let listDepth = 0;
	while (listDepth <= MAX_MARKDOWN_NESTING_DEPTH) {
		while (line[listCursor] === ' ' || line[listCursor] === '\t') listCursor += 1;
		const marker = line[listCursor];
		let markerEnd = listCursor;
		if (marker === '-' || marker === '+' || marker === '*') {
			markerEnd = listCursor + 1;
		} else if (marker && /[0-9]/.test(marker)) {
			while (markerEnd < line.length && /[0-9]/.test(line[markerEnd]!)) markerEnd += 1;
			if (line[markerEnd] !== '.' && line[markerEnd] !== ')') break;
			markerEnd += 1;
		} else {
			break;
		}
		if (line[markerEnd] !== ' ' && line[markerEnd] !== '\t') break;
		while (line[markerEnd] === ' ' || line[markerEnd] === '\t') markerEnd += 1;
		listDepth += 1;
		listCursor = markerEnd;
	}
	if (listDepth > MAX_MARKDOWN_NESTING_DEPTH) {
		return `Markdown list nesting exceeds ${MAX_MARKDOWN_NESTING_DEPTH} levels`;
	}
	return null;
}

function validateMarkdownComplexity(body: string): string | null {
	if (body.length > MAX_VALIDATED_MARKDOWN_CHARS) {
		return `Markdown document is too large to validate (${body.length} characters exceeds ${MAX_VALIDATED_MARKDOWN_CHARS})`;
	}
	let fenceChar = '';
	let fenceLen = 0;
	let mdxState = { depth: 0, tags: 0 };
	let start = 0;
	while (start <= body.length) {
		const newline = body.indexOf('\n', start);
		const end = newline < 0 ? body.length : newline;
		const rawLine = body.slice(start, end);
		const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
		const fenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
		if (fenceChar) {
			if (fenceMatch && fenceMatch[1]![0] === fenceChar && fenceMatch[1]!.length >= fenceLen && /^[ \t]*$/.test(fenceMatch[2] ?? '')) {
				fenceChar = '';
				fenceLen = 0;
			}
		} else if (fenceMatch && !(fenceMatch[1]!.startsWith('`') && (fenceMatch[2] ?? '').includes('`'))) {
			fenceChar = fenceMatch[1]![0]!;
			fenceLen = fenceMatch[1]!.length;
		} else {
			const lineError = guardLineDepth(line);
			if (lineError) return lineError;
			const mdxError = guardMdxLine(line, mdxState);
			if (mdxError) return mdxError;
		}
		if (newline < 0) break;
		start = newline + 1;
	}
	return null;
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

function parseRenderedHtml(html: string): Omit<DocAnalysisSuccess, 'ok' | 'html'> {
	const lineStarts = computeLineStarts(html);
	const document = parseDocument(html, {
		withStartIndices: true,
		decodeEntities: true
	}) as unknown as HtmlDomNode;
	const headingIds = new Set<string>();
	const headings: Array<{ depth: number; id: string }> = [];
	const links: DocLink[] = [];
	let firstH1 = '';
	let foundH1 = false;
	const stack = [...(document.children ?? [])].reverse();
	while (stack.length > 0) {
		const node = stack.pop()!;
		if (
			typeof node.name === 'string' &&
			Array.isArray(node.children) // element nodes (text/comment nodes have no children array)
		) {
			const name = node.name.toLowerCase();
			if (/^h[1-6]$/.test(name)) {
				const id = (node.attribs?.id ?? '').trim();
				if (id) {
					headingIds.add(id);
					headings.push({ depth: Number(name.slice(1)), id });
				}
				if (!foundH1 && name === 'h1') {
					foundH1 = true;
					firstH1 = collectNodeText(node);
				}
			}
			if (name === 'a') {
				const href = (node.attribs?.href ?? '').trim();
				if (href) {
					links.push({
						raw: href,
						line: lineNumberAtOffset(lineStarts, node.startIndex ?? 0)
					});
				}
			}
		}
		if (node.children && node.children.length > 0) {
			for (let index = node.children.length - 1; index >= 0; index -= 1) {
				stack.push(node.children[index]!);
			}
		}
	}
	return { headings, headingIds, links, firstH1 };
}

function rememberAnalysisResult(key: string, result: DocAnalysisResult): DocAnalysisResult {
	const chars = key.length;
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
	const complexityError = validateMarkdownComplexity(body);
	if (complexityError) {
		return rememberAnalysisResult(body, {
			ok: false,
			error: markdownParseErrorMessage(complexityError)
		});
	}
	let html: string;
	try {
		html = renderMarkdownDocument(body).html;
	} catch (error) {
		return rememberAnalysisResult(body, {
			ok: false,
			error: markdownParseErrorMessage(error)
		});
	}
	try {
		const parsed = parseRenderedHtml(html);
		return rememberAnalysisResult(body, { ok: true, html, ...parsed });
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
	docsRoot: string,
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
	const candidates = new Set<string>();
	const normalizedPathOnly = pathOnly.replace(/\.(?:md|mdx)$/i, '');
	const direct = normalizePagePath(normalizedPathOnly);
	if (direct && !isReservedPath(direct)) candidates.add(direct);
	if (docsRoot && normalizedPathOnly.startsWith(`${docsRoot}/`)) {
		const stripped = normalizePagePath(normalizedPathOnly.slice(docsRoot.length + 1));
		if (stripped) candidates.add(stripped);
	}
	const baseDir = (currentPagePath ?? '').split('/').slice(0, -1).join('/');
	const baseDirWithDocsRoot = docsRoot && baseDir ? `${docsRoot}/${baseDir}` : baseDir;
	const resolved = baseDirWithDocsRoot
		? path.posix.normalize(`${baseDirWithDocsRoot}/${normalizedPathOnly}`)
		: path.posix.normalize(normalizedPathOnly);
	if (resolved && !resolved.startsWith('../') && !resolved.startsWith('/')) {
		const mappedWithRoot = mapDocsFilePathToPagePath(`${resolved}.md`, docsRoot);
		if (mappedWithRoot) candidates.add(mappedWithRoot);
		const mappedAtRoot = mapDocsFilePathToPagePath(`${resolved}.md`, '');
		if (mappedAtRoot) candidates.add(mappedAtRoot);
		const strippedResolved = docsRoot && resolved.startsWith(`${docsRoot}/`)
			? resolved.slice(docsRoot.length + 1)
			: resolved;
		const fallback = normalizePagePath(strippedResolved);
		if (fallback) candidates.add(fallback);
	}
	const matched = [...candidates].find((candidate) => knownPagePaths.has(candidate));
	if (!matched) return false;
	return checkResolvedAnchor(matched, decodedAnchor, headingsByPage);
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
	const manifestFile = normalizedFiles.find((file) =>
		manifestCandidates.some((candidate) => candidate === file.path)
	);
	let manifestPath: string | null = null;
	if (manifestFile) {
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
			analyzedDocs.set(file.path, { markdown, doc, analysis });
			continue;
		}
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
			if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
				const checked = validateExternalLink(raw);
				if (!checked.ok) {
					issues.push(
						issue(
							'invalid_link',
							filePath,
							checked.message ?? 'Invalid external URL',
							link.line
						)
					);
				}
				continue;
			}
			if (
				!checkInternalLinkTarget(
					raw,
					currentPagePath,
					docsRoot,
					knownPagePaths,
					headingsByPage
				)
			) {
				issues.push(
					issue(
						'dead_link',
						filePath,
						`Internal link target not found: "${raw}"`,
						link.line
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
