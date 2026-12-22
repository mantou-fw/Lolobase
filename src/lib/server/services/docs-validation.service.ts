import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { parseDocsManifest, type DocsManifest } from '../../domain/docs/docs-manifest.js';
import {
	extractExplicitHeadingIds,
	firstMarkdownHeadingTitle,
	maskMarkdownCode,
	scanMarkdownHeadings
} from '../../domain/docs/markdown-scan.js';
import { getHtmlAttribute, scanHtmlStartTags } from '../../domain/docs/html-scan.js';
import { getManifestNavGroups } from '../../domain/docs/docs-manifest.js';
import {
	isReservedPath,
	isValidPagePath,
	normalizePagePath
} from '../../domain/page/page-path.js';
import { tagListSchema } from '../../domain/page/page.schema.js';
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
	let title = data.title?.trim() ?? '';
	let titleScanFailed = false;
	if (!title) {
		try {
			title = firstMarkdownHeadingTitle(parsed.body);
		} catch (error) {
			titleScanFailed = true;
			issues.push(issue('invalid_markdown', filePath, markdownParseErrorMessage(error)));
		}
	}
	if (!title && !titleScanFailed) {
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

function lineNumberAt(source: string, index: number, offset = 0): number {
	return offset + source.slice(0, index).split('\n').length;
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

interface ExtractedDocLink {
	raw: string;
	line: number;
}

function extractHeadingIdSet(content: string): Set<string> {
	const ids = new Set<string>();
	for (const heading of scanMarkdownHeadings(content)) ids.add(heading.id);
	for (const explicitId of extractExplicitHeadingIds(content)) ids.add(explicitId);
	return ids;
}

/** Blank out escaped `[` (odd backslash run) while preserving line positions. */
function neutralizeEscapedBrackets(source: string): string {
	const chars = source.split('');
	for (let index = 0; index < source.length; index += 1) {
		if (source[index] !== '[') continue;
		let backslashes = 0;
		for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) {
			backslashes += 1;
		}
		if (backslashes % 2 === 1) chars[index] = ' ';
	}
	return chars.join('');
}

/** Mask image syntax while preserving positions so linked images expose outer links. */
function maskMarkdownImages(source: string): string {
	const chars = source.split('');
	const imageRe =
		/!\[[^\]]*\]\(\s*<?[^)\s>]+>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
	for (const match of source.matchAll(imageRe)) {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		for (let index = start; index < end; index += 1) {
			if (chars[index] !== '\n') chars[index] = ' ';
		}
	}
	return chars.join('');
}

function extractDocLinks(body: string, lineOffset: number): ExtractedDocLink[] {
	const source = maskMarkdownCode(body);
	const neutralized = neutralizeEscapedBrackets(source);
	const linkSource = maskMarkdownImages(neutralized);
	const links: ExtractedDocLink[] = [];
	const wikiRe = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
	for (const match of neutralized.matchAll(wikiRe)) {
		links.push({
			raw: match[1]!.trim(),
			line: lineNumberAt(neutralized, match.index ?? 0, lineOffset)
		});
	}
	const markdownRe =
		/(?<!!)\[((?:[^\]\\]|\\.)*)\]\(\s*(?:<((?:[^<>\\]|\\.)*)>|((?:[^()\s\\]|\\.)+))(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:[^()\\]|\\.)*\)))?\s*\)/g;
	for (const match of linkSource.matchAll(markdownRe)) {
		const raw = (match[2] ?? match[3] ?? '').trim();
		if (!raw) continue;
		links.push({
			raw,
			line: lineNumberAt(linkSource, match.index ?? 0, lineOffset)
		});
	}
	for (const tag of scanHtmlStartTags(source)) {
		if (tag.name !== 'a') continue;
		const raw = (getHtmlAttribute(tag, 'href') ?? '').trim();
		if (raw) {
			links.push({
				raw,
				line: lineNumberAt(source, tag.start, lineOffset)
			});
		}
	}
	const referenceDefinitionRe =
		/^[ \t]*(?:>[ \t]?)*[ \t]*\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?[^\r\n]*$/gm;
	for (const match of linkSource.matchAll(referenceDefinitionRe)) {
		const raw = match[2]!.trim();
		if (raw) {
			links.push({
				raw,
				line: lineNumberAt(linkSource, match.index ?? 0, lineOffset)
			});
		}
	}
	links.sort((a, b) => a.line - b.line || a.raw.localeCompare(b.raw));
	return links;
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

	const headingsByPage = new Map<string, Set<string>>();
	for (const file of normalizedFiles) {
		if (!isMarkdownDocPath(file.path)) continue;
		if (docsRoot && !file.path.startsWith(`${docsRoot}/`)) continue;
		const pagePath = mapDocsFilePathToPagePath(file.path, docsRoot);
		if (pagePath) {
			const parsedMarkdown = parseMarkdownFrontmatter(file.path, file.content);
			try {
				headingsByPage.set(pagePath, extractHeadingIdSet(parsedMarkdown.body));
			} catch (error) {
				headingsByPage.set(pagePath, new Set());
				issues.push(
					issue('invalid_markdown', file.path, markdownParseErrorMessage(error))
				);
			}
		}
	}

	const openApiFiles: string[] = [];
	for (const file of normalizedFiles) {
		if (isMarkdownDocPath(file.path) && docsRoot && !file.path.startsWith(`${docsRoot}/`)) {
			continue;
		}
		if (!isMarkdownDocPath(file.path) && !isOpenApiSpecPath(file.path, file.content)) {
			continue;
		}
		if (!isMarkdownDocPath(file.path)) {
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
			continue;
		}
		const markdown = parseMarkdownFrontmatter(file.path, file.content);
		let doc: ParsedDocFile;
		try {
			doc = parseDocFile(file.path, file.content);
		} catch (error) {
			issues.push(issue('invalid_markdown', file.path, markdownParseErrorMessage(error)));
			continue;
		}
		for (const item of doc.issues) issues.push(item);
		const markdownFailed = doc.issues.some((item) => item.code === 'invalid_markdown');
		const lineOffset = file.content.length - markdown.body.length > 0
			? file.content.slice(0, file.content.length - markdown.body.length).split('\n').length - 1
			: 0;
		const currentPagePath = mapDocsFilePathToPagePath(file.path, docsRoot);
		const linkHeadings = new Map(headingsByPage);
		if (currentPagePath && !markdownFailed) {
			try {
				linkHeadings.set(currentPagePath, extractHeadingIdSet(markdown.body));
			} catch (error) {
				issues.push(
					issue('invalid_markdown', file.path, markdownParseErrorMessage(error))
				);
			}
		}
		if (markdownFailed) continue;
		let docLinks: ExtractedDocLink[];
		try {
			docLinks = extractDocLinks(markdown.body, lineOffset);
		} catch (error) {
			issues.push(issue('invalid_markdown', file.path, markdownParseErrorMessage(error)));
			continue;
		}
		for (const link of docLinks) {
			const raw = link.raw;
			if (!raw) continue;
			if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
				const checked = validateExternalLink(raw);
				if (!checked.ok) {
					issues.push(
						issue(
							'invalid_link',
							file.path,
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
					linkHeadings
				)
			) {
				issues.push(
					issue(
						'dead_link',
						file.path,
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
