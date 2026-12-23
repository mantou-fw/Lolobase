import path from 'node:path';
import { decodeHTML } from 'entities';
import { Parser, parseDocument } from 'htmlparser2';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { parseDocsManifest, type DocsManifest } from '../../domain/docs/docs-manifest.js';
import { getManifestNavGroups } from '../../domain/docs/docs-manifest.js';
import {
	isReservedPath,
	isValidPagePath,
	normalizePagePath
} from '../../domain/page/page-path.js';
import { scanWikiLinks } from '../../domain/page/page-links.js';
import { tagListSchema } from '../../domain/page/page.schema.js';
import { renderMarkdownDocumentWithAudit } from './markdown.service.js';
import {
	analyzeMarkdownProtected,
	cacheProtectedAnalysis,
	collectProtectedRangesFromAst,
	getFirstTopLevelH1,
	parseMarkdownAst,
	walkMarkdownAst,
	type MarkdownAstNode
} from './markdown-ast.js';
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
	| 'duplicate_page_path'
	| 'unsupported_component';

export interface DocsValidationIssue {
	code: DocsValidationIssueCode;
	path: string;
	line?: number;
	/** Error = blocking (ok=false); warning = report-only unless --strict. */
	severity: 'error' | 'warning';
	message: string;
}

export interface DocsValidationResult {
	ok: boolean;
	filesChecked: number;
	manifestPath: string | null;
	openApiFiles: string[];
	issues: DocsValidationIssue[];
	errorCount: number;
	warningCount: number;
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
	line?: number,
	severity: DocsValidationIssue['severity'] = 'error'
): DocsValidationIssue {
	return { code, path: issuePath, ...(line ? { line } : {}), severity, message };
}

const ALLOWED_MDX_COMPONENT_NAMES = new Set([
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

function isEscapedAtOffset(text: string, index: number): boolean {
	let backslashes = 0;
	for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) {
		backslashes += 1;
	}
	return backslashes % 2 === 1;
}

/**
 * AMB-5 / D-20261223-07: report unknown non-whitelist MDX/JSX components with
 * exact 1-based source line numbers, ignoring protected code fences, inline
 * code, and HTML comments. Emitted as non-blocking warnings in Phase 0.
 */
function collectUnsupportedMdxComponentWarnings(
	filePath: string,
	body: string,
	frontmatterLineOffset: number,
	issues: DocsValidationIssue[]
): void {
	const protectedAnalysis = analyzeMarkdownProtected(body);
	if (protectedAnalysis.error) return;
	const ranges = protectedAnalysis.ranges;
	const tagRe = /<\/?([A-Z][A-Za-z0-9]*)(?=[\s/>])/g;
	let rangeIndex = 0;
	let line = 1;
	let lineCursor = 0;
	let match: RegExpExecArray | null;
	while ((match = tagRe.exec(body)) !== null) {
		const start = match.index;
		while (lineCursor < start) {
			const nextNewline = body.indexOf('\n', lineCursor);
			if (nextNewline < 0 || nextNewline >= start) break;
			line += 1;
			lineCursor = nextNewline + 1;
		}
		while (rangeIndex < ranges.length && ranges[rangeIndex]!.end <= start) {
			rangeIndex += 1;
		}
		const range = ranges[rangeIndex];
		if (range && start >= range.start && start < range.end) continue;
		if (match[0].startsWith('</')) continue;
		if (isEscapedAtOffset(body, start)) continue;
		const previous = start > 0 ? body[start - 1]! : '';
		// Generic type syntax such as Array<T> is not an MDX component tag.
		if (previous && /[A-Za-z0-9_$]/.test(previous)) continue;
		const tagName = match[1]!;
		if (ALLOWED_MDX_COMPONENT_NAMES.has(tagName)) continue;
		issues.push(
			issue(
				'unsupported_component',
				filePath,
				`Unsupported MDX component <${tagName}> (not in the allowed docs component list)`,
				line + frontmatterLineOffset,
				'warning'
			)
		);
	}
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

function canonicalizeHref(raw: string): string {
	let value = decodeHTML(raw.trim());
	value = value.replace(/\\([\\`*_{}\[\]()#+\-.!>~|&?/%:;=@^$'"])/g, '$1');
	try {
		value = decodeURIComponent(value);
	} catch {
		// Keep the escaped value when percent decoding fails.
	}
	return value.trim();
}

function buildNewlineOffsets(text: string): number[] {
	const offsets: number[] = [];
	let index = text.indexOf('\n');
	while (index >= 0) {
		offsets.push(index);
		index = text.indexOf('\n', index + 1);
	}
	return offsets;
}

function lineNumberAtOffset(newlineOffsets: readonly number[], offset: number): number {
	let low = 0;
	let high = newlineOffsets.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (newlineOffsets[mid]! < offset) low = mid + 1;
		else high = mid;
	}
	return low + 1;
}

function parseRenderedHtml(html: string): {
	headings: Array<{ depth: number; id: string }>;
	headingIds: Set<string>;
	links: Array<{ raw: string }>;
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
	return { headings, headingIds, links };
}

interface AstSourceCandidate {
	start: number;
	line: number;
}

function mergeExclusionRanges(
	ranges: Array<{ start: number; end: number }>
): Array<{ start: number; end: number }> {
	const sorted = ranges
		.filter((range) => range.end > range.start)
		.sort((left, right) => left.start - right.start || left.end - right.end);
	const merged: Array<{ start: number; end: number }> = [];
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

function collectSourceLinkCandidates(
	root: MarkdownAstNode,
	body: string,
	protectedRanges?: readonly { start: number; end: number }[]
): Map<string, AstSourceCandidate[]> {
	const newlineOffsets = buildNewlineOffsets(body);
	const ranges = protectedRanges ?? collectProtectedRangesFromAst(root, body.length);
	const byKey = new Map<string, AstSourceCandidate[]>();
	const canonicalCache = new Map<string, string>();
	const canonicalize = (raw: string): string => {
		const cached = canonicalCache.get(raw);
		if (cached !== undefined) return cached;
		const value = canonicalizeHref(raw);
		canonicalCache.set(raw, value);
		return value;
	};
	const add = (start: number, rawDestination: string, line: number): void => {
		const key = canonicalize(rawDestination);
		if (!key) return;
		const candidate: AstSourceCandidate = { start, line };
		const queue = byKey.get(key);
		if (queue) queue.push(candidate);
		else byKey.set(key, [candidate]);
	};

	const definitions = new Map<string, { url: string; line: number }>();
	if (body.includes('[')) {
		walkMarkdownAst(root, (node) => {
			if (node.type !== 'definition') return true;
			const identifier = (node.identifier ?? node.label ?? '').trim().toLowerCase();
			const url = (node.url ?? '').trim();
			if (identifier && url && !definitions.has(identifier)) {
				definitions.set(identifier, {
					url,
					line: node.position?.start.line ?? 1
				});
			}
			return true;
		});
	}

	const hasWikiSyntax = body.includes('[[');
	const htmlRanges: Array<{ start: number; end: number }> = [];
	let htmlAnchorParserStart = 0;
	let htmlAnchorNodeOffset = 0;
	let htmlAnchorValueLength = 1;
	let htmlAnchorParser: Parser;
	htmlAnchorParser = new Parser(
		{
			onopentag(name, attribs) {
				if (name !== 'a' && name !== 'Card') return;
				const rawHref = name === 'a' ? attribs.href ?? '' : attribs.href ?? attribs.url ?? '';
				const href = rawHref.trim();
				if (!href) return;
				const localOffset = Math.max(
					0,
					Math.min(htmlAnchorValueLength, htmlAnchorParser.startIndex - htmlAnchorParserStart)
				);
				const rawOffset = htmlAnchorNodeOffset + localOffset;
				add(rawOffset, href, lineNumberAtOffset(newlineOffsets, rawOffset));
			}
		},
		{
			decodeEntities: true,
			recognizeSelfClosing: true,
			lowerCaseTags: false
		}
	);
	walkMarkdownAst(root, (node) => {
		const position = node.position;
		switch (node.type) {
			case 'link': {
				if (position) {
					const slice = body.slice(position.start.offset, position.end.offset).trim();
					if (slice.startsWith('<') && slice.endsWith('>')) return false;
					const url = (node.url ?? '').trim();
					if (url) add(position.start.offset, url, position.start.line);
				}
				return false;
			}
			case 'image':
			case 'imageReference':
			case 'definition':
			case 'code':
			case 'inlineCode':
				return false;
			case 'linkReference': {
				const identifier = (node.identifier ?? node.label ?? '')
					.trim()
					.toLowerCase();
				const definition = definitions.get(identifier);
				if (position && definition) {
					add(position.start.offset, definition.url, definition.line);
				}
				return false;
			}
			case 'html': {
				if (position) {
					if (hasWikiSyntax) {
						htmlRanges.push({
							start: position.start.offset,
							end: position.end.offset
						});
					}
					const value = node.value ?? '';
					const trimmed = value.trimStart();
					if (
						!trimmed.startsWith('<!--') &&
						!/^<\/(?:a|Card)\s*>/.test(trimmed)
					) {
						htmlAnchorParserStart = htmlAnchorParser.startIndex;
						htmlAnchorNodeOffset = position.start.offset;
						htmlAnchorValueLength = value.length;
						htmlAnchorParser.write(value);
					}
				}
				return false;
			}
			default:
				return true;
		}
	});

	if (hasWikiSyntax) {
		const exclusions = mergeExclusionRanges([...ranges, ...htmlRanges]);
		const scanSegment = (start: number, end: number): void => {
			if (start >= end) return;
			scanWikiLinks(body, start, end, (match) => {
				const rawTarget = match.rawTarget.trim();
				if (!rawTarget) return;
				if (/^(?:https?:|mailto:|tel:|#|data:|javascript:)/i.test(rawTarget)) return;
				const withoutSuffix = rawTarget.split('#')[0]!.split('?')[0]!.trim();
				if (!withoutSuffix || withoutSuffix.startsWith('/_')) return;
				const normalized = normalizePagePath(withoutSuffix);
				if (!normalized || isReservedPath(normalized)) return;
				add(match.start, `/${normalized}`, lineNumberAtOffset(newlineOffsets, match.start));
			});
		};
		let cursor = 0;
		for (const range of exclusions) {
			if (range.start > cursor) scanSegment(cursor, range.start);
			cursor = Math.max(cursor, range.end);
		}
		if (cursor < body.length) scanSegment(cursor, body.length);
	}

	for (const queue of byKey.values()) {
		queue.sort((left, right) => left.start - right.start);
	}
	return byKey;
}

function assignSourceLinkLines(
	root: MarkdownAstNode,
	body: string,
	links: Array<{ raw: string }>,
	protectedRanges?: readonly { start: number; end: number }[]
): DocLink[] {
	if (links.length === 0) return [];
	const index = collectSourceLinkCandidates(root, body, protectedRanges);
	const consumed = new Map<string, number>();
	const canonicalCache = new Map<string, string>();
	const mapped: DocLink[] = [];
	for (const link of links) {
		let key = canonicalCache.get(link.raw);
		if (key === undefined) {
			key = canonicalizeHref(link.raw);
			canonicalCache.set(link.raw, key);
		}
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
	const parsedAst = parseMarkdownAst(body);
	if (!parsedAst.ok) {
		return rememberAnalysisResult(body, {
			ok: false,
			error: markdownParseErrorMessage(parsedAst.error)
		});
	}
	cacheProtectedAnalysis(body, parsedAst.protectedRanges, null);
	const firstH1 = getFirstTopLevelH1(parsedAst.root);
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
		const parsed = parseRenderedHtml(rendered.html);
		const links = assignSourceLinkLines(
			parsedAst.root,
			body,
			parsed.links,
			parsedAst.protectedRanges
		);
		return rememberAnalysisResult(body, {
			ok: true,
			headings: parsed.headings,
			headingIds: parsed.headingIds,
			links,
			firstH1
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
	const manifestFilesByPath = new Map<string, { path: string; content: string }>();
	for (const file of normalizedFiles) {
		if (
			manifestCandidates.some((candidate) => candidate === file.path) &&
			!manifestFilesByPath.has(file.path)
		) {
			manifestFilesByPath.set(file.path, file);
		}
	}
	const manifestFiles = [...manifestFilesByPath.values()];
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
			collectUnsupportedMdxComponentWarnings(
				file.path,
				markdown.body,
				frontmatterLineOffset,
				issues
			);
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
	const errorCount = sorted.filter((item) => item.severity === 'error').length;
	const warningCount = sorted.filter((item) => item.severity === 'warning').length;
	return {
		ok: errorCount === 0,
		filesChecked: normalizedFiles.length,
		manifestPath,
		openApiFiles: [...new Set(openApiFiles)].sort(),
		issues: sorted,
		errorCount,
		warningCount
	};
}

export function formatDocsValidationReport(
	result: DocsValidationResult,
	format: 'text' | 'json' = 'text'
): string {
	if (format === 'json') return JSON.stringify(result, null, 2);
	const lines: string[] = [];
	lines.push(
		`docs validation: ${result.ok ? 'PASS' : 'FAIL'} (${result.filesChecked} files checked, ${result.errorCount} errors, ${result.warningCount} warnings)`
	);
	if (result.manifestPath) lines.push(`manifest: ${result.manifestPath}`);
	if (result.openApiFiles.length > 0) {
		lines.push(`openapi: ${result.openApiFiles.join(', ')}`);
	}
	for (const item of result.issues) {
		const location = item.line ? `${item.path}:${item.line}` : item.path;
		lines.push(`- [${item.code}] (${item.severity}) ${location}: ${item.message}`);
	}
	return lines.join('\n');
}
