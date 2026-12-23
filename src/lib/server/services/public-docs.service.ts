import { createHash } from 'node:crypto';
import {
	decodeSafePath,
	formatSegmentLabel,
	isReservedPath,
	isValidPagePath,
	isValidSegment,
	normalizePagePath,
	normalizeSegment
} from '../../domain/page/page-path.js';
import { buildRawMarkdownUrl, encodePagePathForUrl } from '../../domain/page/page-markdown.js';
import { buildPublicMcpPath } from '../../domain/docs/public-page-actions.js';
import { AGENT_API_ENDPOINTS, MCP_PROMPTS, buildWikiKbSkillMarkdown } from '../../domain/mcp/mcp-guide.js';
import {
	findManifestRedirect,
	getManifestExcludeRules,
	getManifestNavGroups,
	getManifestNavTabs,
	getManifestVersions,
	isManifestPathExcluded,
	normalizeStoredDocsManifest,
	resolveManifestBranding,
	resolveManifestContextual,
	type DocsManifest,
	type DocsManifestBranding,
	type DocsManifestNavGroup,
	type DocsManifestNavTab,
	type DocsManifestVersion
} from '../../domain/docs/docs-manifest.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { anonymousReader, canRead } from '../../domain/page/page-access.js';
import { getServerConfig } from '../config/env.js';
import {
	findPublicPageByPath,
	findPublicPageSummaryByPath,
	listAllPublicPagesWithWorkspace,
	listPublicPageSummaries,
	listPublicPages,
	type PublicPageRecord,
	type PublicPageSummaryRecord
} from '../repositories/page.repo.js';
import {
	findPublicWorkspaceCacheInfo,
	type PublicWorkspaceCacheInfo
} from '../repositories/workspace.repo.js';
import { cacheGetOrSet, buildCacheKey } from '../cache/cache-store.js';
import { getRequestCached } from '../cache/request-cache.js';
import { withTx } from '../db/client.js';
import { getTenantContext } from '../db/tenant-context.js';
import { getWorkspaceDocsSnippetMap } from './docs-snippet.service.js';
import { renderPublicMarkdownDocument } from './markdown.service.js';
import { parsePublicAssetReference, buildPublicAssetPath } from '../security/sanitizer.js';
import { parseAndRenderOpenApiDocument } from './openapi.service.js';
import type {
	PublicDocsNavGroup,
	PublicDocsNavPage,
	PublicDocsPageData,
	PublicDocsPageResolution,
	PublicDocsSeoMeta,
	PublicDocsShell
} from '../../domain/docs/public-docs.types.js';

export type {
	PublicDocsNavGroup,
	PublicDocsNavPage,
	PublicDocsPageData,
	PublicDocsPageResolution,
	PublicDocsSeoMeta,
	PublicDocsShell
} from '../../domain/docs/public-docs.types.js';

export const PUBLIC_DOCS_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
export const PUBLIC_DOCS_HTML_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
export const PUBLIC_DOCS_CACHE_TTL_MS = 5 * 60 * 1000;

/** Optional CDN s-maxage only when explicitly configured (off by default). */
export function resolvePublicDocsHtmlCacheControl(): string {
	const raw = process.env.PUBLIC_DOCS_CDN_MAX_AGE?.trim();
	if (raw) {
		const parsed = Number.parseInt(raw, 10);
		if (Number.isFinite(parsed) && parsed > 0) {
			return `${PUBLIC_DOCS_HTML_CACHE_CONTROL}, s-maxage=${parsed}`;
		}
	}
	return PUBLIC_DOCS_HTML_CACHE_CONTROL;
}

export function resolvePublicDocsCacheControl(): string {
	return resolvePublicDocsHtmlCacheControl();
}

export function computePublicDocsEtag(input: {
	contentRevision: number;
	workspaceSlug: string;
	pagePath: string;
	organizationId?: string;
	workspaceId?: string;
	buildId?: string;
}): string {
	const buildId = input.buildId ?? process.env.APP_BUILD_ID ?? process.env.BUILD_ID ?? 'dev';
	const digest = createHash('sha256')
		.update(
			`${input.organizationId ?? ''}:${input.workspaceId ?? ''}:${input.contentRevision}:${input.workspaceSlug}:${input.pagePath}:${buildId}`
		)
		.digest('base64url')
		.slice(0, 24);
	return `"${input.contentRevision}-${digest}"`;
}

/** Content-addressed ETag for public text endpoints (.md, llms.txt, sitemap.xml). */
export function computePublicTextEtag(input: {
	kind: 'markdown' | 'llms' | 'llms-full' | 'sitemap' | 'skill' | 'search';
	workspaceSlug?: string;
	pagePath?: string;
	body: string;
}): string {
	const buildId = process.env.APP_BUILD_ID ?? process.env.BUILD_ID ?? 'dev';
	const digest = createHash('sha256')
		.update(
			`${input.kind}:${input.workspaceSlug ?? ''}:${input.pagePath ?? ''}:${buildId}:${input.body}`
		)
		.digest('base64url')
		.slice(0, 24);
	return `"${input.kind}-${digest}"`;
}
export const PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE = 'text/markdown; charset=utf-8';
export const PUBLIC_DOCS_TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8';
export const PUBLIC_DOCS_SITEMAP_CONTENT_TYPE = 'application/xml; charset=utf-8';

export function getPublicDocsHtmlResponseHeaders(
	isAuthenticated: boolean
): Record<string, string> {
	return isAuthenticated
		? { 'Cache-Control': 'private, no-store', Vary: 'Accept, Cookie' }
		: { 'Cache-Control': resolvePublicDocsHtmlCacheControl(), Vary: 'Accept, Cookie' };
}

export function getPublicDocsTextResponseHeaders(
	isAuthenticated: boolean,
	etag?: string
): Record<string, string> {
	if (isAuthenticated) {
		return { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
	}
	return {
		'Cache-Control': resolvePublicDocsCacheControl(),
		Vary: 'Cookie',
		...(etag ? { ETag: etag } : {})
	};
}

export function getPublicDocsRedirectHeaders(): Record<string, string> {
	return { 'Cache-Control': 'no-store', Vary: 'Cookie' };
}

/**
 * E4.6 HTTP `Link` discovery header for public docs HTML: `llms.txt` index,
 * the page's raw Markdown alternate, and the anonymous workspace MCP endpoint.
 * Targets are root-relative and percent-encoded so a page path can never
 * inject header syntax.
 */
export function buildPublicDocsLinkHeader(workspaceSlug: string, pagePath: string): string {
	const markdown = buildRawMarkdownUrl(workspaceSlug, pagePath);
	const mcp = buildPublicMcpPath(workspaceSlug);
	return [
		'</llms.txt>; rel="llms"',
		`<${markdown}>; rel="alternate"; type="text/markdown"`,
		`<${mcp}>; rel="mcp"`
	].join(', ');
}

/**
 * Headers for a Markdown negotiated response (E4.4 / AMB-P1-4): always
 * `Vary: Accept, Cookie`; authenticated callers stay private/no-store while
 * anonymous callers keep the public docs revalidation policy + ETag.
 */
export function getPublicDocsMarkdownNegotiationHeaders(
	isAuthenticated: boolean,
	etag?: string
): Record<string, string> {
	if (isAuthenticated) {
		return {
			'Cache-Control': 'private, no-store',
			Vary: 'Accept, Cookie',
			'X-Content-Type-Options': 'nosniff'
		};
	}
	return {
		'Cache-Control': resolvePublicDocsCacheControl(),
		Vary: 'Accept, Cookie',
		'X-Content-Type-Options': 'nosniff',
		...(etag ? { ETag: etag } : {})
	};
}

function publicDocsMarkdownNotFoundResponse(): Response {
	return new Response('Not found', {
		status: 404,
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'no-store',
			Vary: 'Accept, Cookie',
			'X-Content-Type-Options': 'nosniff'
		}
	});
}

/**
 * Resolve `Accept: text/markdown` for a public docs HTML URL (E4.4). Returns
 * null only when the URL is not a docs page (e.g. the `/search` app route) so
 * the caller can fall through to normal HTML rendering. Private, draft,
 * excluded, cross-org and missing pages all share one uniform 404 body.
 */
export async function resolvePublicDocsMarkdownNegotiation(input: {
	pathname: string;
	origin?: string;
	bypassCache?: boolean;
	isAuthenticated?: boolean;
}): Promise<Response | null> {
	const match = /^\/w\/([^/]+)(\/.*)?$/.exec(input.pathname);
	if (!match) return null;
	const workspaceSlug = normalizeSegment(decodeSafePath(match[1] ?? ''));
	if (!workspaceSlug || !isValidSegment(workspaceSlug)) return null;
	const rest = (match[2] ?? '').replace(/\/+$/, '');
	if (rest === '/search') return null;
	let pagePath = normalizePagePath(rest);
	if (!pagePath) {
		const homePath = await getPublicDocsHomePath(workspaceSlug, {
			bypassCache: input.bypassCache
		});
		if (!homePath) return publicDocsMarkdownNotFoundResponse();
		pagePath = homePath;
	}
	if (!isValidPagePath(pagePath) || isReservedPath(pagePath)) {
		return publicDocsMarkdownNotFoundResponse();
	}
	const redirectDecision = await resolvePublicDocsRedirectDecision(pagePath, workspaceSlug, {
		bypassCache: input.bypassCache
	});
	if (redirectDecision.kind === 'invalid') return publicDocsMarkdownNotFoundResponse();
	if (redirectDecision.kind === 'redirect') {
		return new Response(null, {
			status: 308,
			headers: {
				Location: buildPublicDocsPagePath(workspaceSlug, redirectDecision.to),
				'Cache-Control': 'no-store',
				Vary: 'Accept, Cookie'
			}
		});
	}
	const result = await getPublicPageMarkdownResult(pagePath, workspaceSlug, {
		bypassCache: input.bypassCache,
		origin: input.origin
	});
	if (!result) return publicDocsMarkdownNotFoundResponse();
	return new Response(result.content, {
		status: 200,
		headers: {
			'Content-Type': PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
			...getPublicDocsMarkdownNegotiationHeaders(Boolean(input.isAuthenticated), result.etag)
		}
	});
}

/**
 * Resolve an optional ?workspace= query value to a safe, single tenant slug.
 * Missing/empty defaults to the default workspace; invalid slugs become an
 * empty string so callers return an empty result instead of scanning tenants.
 */
export function resolvePublicWorkspaceSlug(raw?: string | null): string {
	const normalized = normalizeSegment(raw ?? '');
	if (!normalized) return DEFAULT_WORKSPACE_SLUG;
	return isValidSegment(normalized) ? normalized : '';
}

function trimOrigin(origin: string | undefined): string {
	return (origin ?? '').trim().replace(/\/+$/, '');
}

function collapseWhitespace(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

function escapeMarkdownLabel(value: string): string {
	return collapseWhitespace(value)
		.replace(/\\/g, '\\\\')
		.replace(/\[/g, '\\[')
		.replace(/\]/g, '\\]');
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function buildPageUrl(origin: string, workspaceSlug: string, pagePath: string): string {
	const relative = buildRawMarkdownUrl(workspaceSlug, pagePath);
	return `${trimOrigin(origin)}${relative}`;
}

export function buildPublicDocsPagePath(
	workspaceSlug: string,
	pagePath: string
): string {
	return `/w/${encodeURIComponent(workspaceSlug)}/${encodePagePathForUrl(pagePath)}`;
}

function sanitizeRequestOrigin(origin?: string): string {
	const trimmed = trimOrigin(origin);
	if (!trimmed) return '';
	try {
		const parsed = new URL(trimmed);
		if (
			(parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
			!parsed.hostname ||
			parsed.username ||
			parsed.password
		) {
			return '';
		}
		return trimOrigin(parsed.origin);
	} catch {
		return '';
	}
}

export function getPublicSiteOrigin(origin?: string): string {
	const configured = trimOrigin(getServerConfig().publicSiteUrl);
	if (configured) return configured;
	const requestOrigin = sanitizeRequestOrigin(origin);
	if (requestOrigin) return requestOrigin;
	return 'http://localhost:3000';
}

export interface PublicDocsContext {
	workspace: PublicWorkspaceCacheInfo;
	manifest: DocsManifest;
}

async function runPublicInTenant<T>(fn: () => Promise<T>): Promise<T> {
	if (getTenantContext()?.orgId) {
		return withTx(async () => fn());
	}
	return fn();
}

async function loadPublicManifestContext(
	workspaceSlug: string
): Promise<PublicDocsContext | null> {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	if (!slug) return null;
	const tenantKey = getTenantContext()?.orgId ?? 'default';
	return getRequestCached(`public-docs-context:${tenantKey}:${slug}`, async () => {
		const workspace = await findPublicWorkspaceCacheInfo(slug);
		if (!workspace) return null;
		const manifest = normalizeStoredDocsManifest(workspace.docsManifest);
		if (!manifest) return null;
		return { workspace, manifest };
	});
}

/** Revision identity exported for asset reference cache keys. */
export async function getPublicWorkspaceCacheContext(workspaceSlug: string): Promise<{
	orgId: string;
	workspaceId: string;
	contentRevision: number;
	slug: string;
	manifest: DocsManifest;
	workspace: PublicWorkspaceCacheInfo;
} | null> {
	return runPublicInTenant(async () => {
		const context = await loadPublicManifestContext(workspaceSlug);
		if (!context) return null;
		return {
			orgId: context.workspace.organizationId,
			workspaceId: context.workspace.id,
			contentRevision: context.workspace.contentRevision,
			slug: context.workspace.slug,
			manifest: context.manifest,
			workspace: context.workspace
		};
	});
}

function filterExposedPublicSummaries(
	context: PublicDocsContext,
	pages: PublicPageSummaryRecord[]
): PublicPageSummaryRecord[] {
	return pages.filter(
		(page) =>
			!isManifestPathExcluded(context.manifest, page.path) &&
			canRead(anonymousReader(), {
				path: page.path,
				visibility: 'public',
				publishState: 'published'
			})
	);
}

async function getCachedPublicSummaries(
	context: PublicDocsContext,
	useCache = true
): Promise<PublicPageSummaryRecord[]> {
	const compute = async () =>
		filterExposedPublicSummaries(
			context,
			await listPublicPageSummaries(context.workspace.slug)
		);
	if (!useCache) return compute();
	const key = buildCacheKey([
		'public',
		'summaries',
		context.workspace.organizationId,
		context.workspace.id,
		context.workspace.contentRevision
	]);
	return cacheGetOrSet(key, PUBLIC_DOCS_CACHE_TTL_MS, compute);
}

async function getCachedPublicShell(
	context: PublicDocsContext,
	summaries: PublicPageSummaryRecord[],
	requestOrigin: string | undefined,
	useCache = true
): Promise<PublicDocsShell | null> {
	const siteOrigin = getPublicSiteOrigin(requestOrigin);
	const compute = async () => buildPublicDocsShell(context, summaries, siteOrigin);
	if (!useCache) return compute();
	const key = buildCacheKey([
		'public',
		'shell',
		context.workspace.organizationId,
		context.workspace.id,
		context.workspace.contentRevision,
		context.workspace.slug,
		siteOrigin
	]);
	return cacheGetOrSet(key, PUBLIC_DOCS_CACHE_TTL_MS, compute);
}

async function listExposedPublicPages(
	workspaceSlug: string,
	manifest?: DocsManifest
): Promise<PublicPageRecord[]> {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	if (!slug) return [];
	let effectiveManifest = manifest;
	if (!effectiveManifest) {
		const context = await loadPublicManifestContext(slug);
		if (!context) return [];
		effectiveManifest = context.manifest;
	}
	const pages = await listPublicPages(slug);
	return pages.filter(
		(page) =>
			!isManifestPathExcluded(effectiveManifest!, page.path) &&
			canRead(anonymousReader(), {
				path: page.path,
				visibility: 'public',
				publishState: 'published'
			})
	);
}

export async function getPublicPages(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicPageRecord[]> {
	return runPublicInTenant(() => listExposedPublicPages(workspaceSlug));
}

/**
 * Exposed public page summaries (public + published + manifest exclude +
 * canRead). Shared-cache backed unless `bypassCache` (authenticated callers).
 */
export async function getPublicExposedPageSummaries(
	workspaceSlug: string,
	options: { bypassCache?: boolean } = {}
): Promise<PublicPageSummaryRecord[]> {
	return runPublicInTenant(async () => {
		const context = await loadPublicManifestContext(workspaceSlug);
		if (!context) return [];
		return getCachedPublicSummaries(context, !options.bypassCache);
	});
}

export async function getPublicPageRecord(
	pagePath: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	options: { bypassCache?: boolean } = {}
): Promise<PublicPageRecord | null> {
	return runPublicInTenant(async () => {
		const slug = resolvePublicWorkspaceSlug(workspaceSlug);
		const normalizedPath = normalizePagePath(pagePath);
		if (!slug || !normalizedPath || !isValidPagePath(normalizedPath)) return null;
		const context = await loadPublicManifestContext(slug);
		if (!context) return null;
		if (isManifestPathExcluded(context.manifest, normalizedPath)) return null;
		const key = buildCacheKey([
			'public',
			'markdown-record',
			context.workspace.organizationId,
			context.workspace.id,
			context.workspace.contentRevision,
			context.workspace.slug,
			normalizedPath
		]);
		const compute = async () => {
			const record = await findPublicPageByPath(normalizedPath, slug);
			if (
				!record ||
				!canRead(anonymousReader(), {
					path: record.path,
					visibility: 'public',
					publishState: 'published'
				})
			) {
				return null;
			}
			return record;
		};
		if (options.bypassCache) return compute();
		return cacheGetOrSet(key, PUBLIC_DOCS_CACHE_TTL_MS, compute);
	});
}

export async function getPublicPageMarkdown(
	pagePath: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	options: { bypassCache?: boolean; origin?: string } = {}
): Promise<string | null> {
	const page = await getPublicPageRecord(pagePath, workspaceSlug, {
		bypassCache: options.bypassCache
	});
	if (!page) return null;
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	if (!slug) return null;
	const snippets = await getWorkspaceDocsSnippetMap(slug);
	const origin = getPublicSiteOrigin(options.origin);
	const rendered = renderPublicMarkdownDocument(page.content, slug, snippets, origin);
	return rendered.markdown;
}

export async function getPublicPageMarkdownResult(
	pagePath: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	options: { bypassCache?: boolean; origin?: string } = {}
): Promise<{ content: string; etag: string; pagePath: string; workspaceSlug: string } | null> {
	const page = await getPublicPageRecord(pagePath, workspaceSlug, {
		bypassCache: options.bypassCache
	});
	if (!page) return null;
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	if (!slug) return null;
	const snippets = await getWorkspaceDocsSnippetMap(slug);
	const origin = getPublicSiteOrigin(options.origin);
	const rendered = renderPublicMarkdownDocument(page.content, slug, snippets, origin);
	return {
		content: rendered.markdown,
		etag: computePublicTextEtag({
			kind: 'markdown',
			workspaceSlug: slug,
			pagePath: page.path,
			body: rendered.markdown
		}),
		pagePath: page.path,
		workspaceSlug: slug
	};
}

export async function findPublicPageRecord(
	pagePath: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicPageRecord | null> {
	return getPublicPageRecord(pagePath, workspaceSlug);
}

async function resolvePublicRedirectTarget(
	manifest: DocsManifest,
	workspaceSlug: string,
	rawTarget: string
): Promise<string | null> {
	const target = normalizePagePath(rawTarget);
	if (!target || !isValidPagePath(target)) return null;
	if (isManifestPathExcluded(manifest, target)) return null;
	const targetPage = await findPublicPageSummaryByPath(target, workspaceSlug);
	return targetPage ? targetPage.path : null;
}

export type PublicDocsRedirectDecision =
	| { kind: 'none' }
	| { kind: 'redirect'; to: string }
	| { kind: 'invalid' };

/** Resolve whether a public page redirects; invalid/excluded destinations are blocked. */
export async function resolvePublicDocsRedirectDecision(
	pagePath: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	options: { bypassCache?: boolean } = {}
): Promise<PublicDocsRedirectDecision> {
	const source = await getPublicPageRecord(pagePath, workspaceSlug, options);
	if (!source) return { kind: 'none' };
	const context = await loadPublicManifestContext(workspaceSlug);
	if (!context) return { kind: 'invalid' };
	const target = findManifestRedirect(context.manifest, source.path);
	if (!target) return { kind: 'none' };
	const safeTarget = await resolvePublicRedirectTarget(
		context.manifest,
		context.workspace.slug,
		target
	);
	return safeTarget ? { kind: 'redirect', to: safeTarget } : { kind: 'invalid' };
}

/** Find a safe manifest redirect (source and destination must both be public docs). */
export async function findPublicDocsRedirect(
	pagePath: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	options: { bypassCache?: boolean } = {}
): Promise<string | null> {
	const decision = await resolvePublicDocsRedirectDecision(pagePath, workspaceSlug, options);
	return decision.kind === 'redirect' ? decision.to : null;
}

function filterUsefulVersions<T extends { path: string }>(
	versions: ReturnType<typeof getManifestVersions>,
	pages: T[]
): ReturnType<typeof getManifestVersions> {
	return versions.filter(
		(version) =>
			!version.pathPrefix ||
			pages.some(
				(page) => page.path === version.pathPrefix || page.path.startsWith(`${version.pathPrefix}/`)
			)
	);
}

function buildNavPage(page: { path: string; title: string }): PublicDocsNavPage {
	return { path: page.path, title: page.title || page.path, icon: '' };
}

function buildAutoGroups(pages: Array<{ path: string; title: string }>): PublicDocsNavGroup[] {
	const groups = new Map<string, PublicDocsNavPage[]>();
	for (const page of [...pages].sort((a, b) => a.path.localeCompare(b.path))) {
		const segments = page.path.split('/');
		const groupKey = segments.length > 1 ? segments[0]! : 'Overview';
		const list = groups.get(groupKey) ?? [];
		list.push(buildNavPage(page));
		groups.set(groupKey, list);
	}
	return [...groups.entries()].map(([key, entries]) => ({
		title: key === 'Overview' ? 'Overview' : formatSegmentLabel(key),
		pages: entries
	}));
}

function buildManifestGroups(
	manifestGroups: DocsManifestNavGroup[],
	pageByPath: Map<string, { path: string; title: string }>,
	usedPaths: Set<string>
): PublicDocsNavGroup[] {
	return manifestGroups
		.map((group) => {
			const pages: PublicDocsNavPage[] = [];
			for (const reference of group.pages) {
				const page = pageByPath.get(reference.path);
				if (!page) continue;
				usedPaths.add(page.path);
				pages.push({
					path: page.path,
					title: reference.title || page.title || page.path,
					icon: ''
				});
			}
			return { title: group.title, pages };
		})
		.filter((group) => group.pages.length > 0);
}

function resolveRedirectTargetFromSummaries(
	manifest: DocsManifest,
	summaries: PublicPageSummaryRecord[],
	rawTarget: string
): string | null {
	const target = normalizePagePath(rawTarget);
	if (!target || !isValidPagePath(target)) return null;
	if (isManifestPathExcluded(manifest, target)) return null;
	return summaries.some((page) => page.path === target) ? target : null;
}

function buildPublicDocsShell(
	context: PublicDocsContext,
	summaries: PublicPageSummaryRecord[],
	siteOrigin: string
): PublicDocsShell | null {
	const { workspace, manifest } = context;
	if (summaries.length === 0) return null;
	const pageByPath = new Map(summaries.map((page) => [page.path, page]));
	const usedPaths = new Set<string>();
	const manifestGroups = buildManifestGroups(getManifestNavGroups(manifest), pageByPath, usedPaths);
	const remaining = summaries.filter((page) => !usedPaths.has(page.path));
	const autoGroups = buildAutoGroups(remaining);
	const groups = [...manifestGroups];
	for (const autoGroup of autoGroups) {
		const existing = groups.find(
			(group) => group.title.toLowerCase() === autoGroup.title.toLowerCase()
		);
		if (existing) {
			const existingPaths = new Set(existing.pages.map((page) => page.path));
			existing.pages.push(...autoGroup.pages.filter((page) => !existingPaths.has(page.path)));
		} else {
			groups.push(autoGroup);
		}
	}
	const tabs = getManifestNavTabs(manifest)
		.map((tab) => {
			const used = new Set(usedPaths);
			const tabGroups = buildManifestGroups(tab.groups, pageByPath, used);
			const tabPages = tab.pages
				.map((reference) => {
					const page = pageByPath.get(reference.path);
					return page ? { path: page.path, title: reference.title || page.title, icon: '' } : null;
				})
				.filter((page): page is PublicDocsNavPage => Boolean(page));
			return { title: tab.title, groups: tabGroups, pages: tabPages };
		})
		.filter((tab) => tab.groups.length > 0 || tab.pages.length > 0);
	const rawBranding = resolveManifestBranding(manifest, workspace.name || workspace.slug);
	const rewriteBrandingAsset = (raw: string): string => {
		if (!raw) return raw;
		const reference = parsePublicAssetReference(raw, { siteOrigin });
		if (!reference) return raw;
		return buildPublicAssetPath(workspace.slug, reference.assetId, reference.suffix);
	};
	const branding: DocsManifestBranding = {
		...rawBranding,
		logo: rewriteBrandingAsset(rawBranding.logo),
		favicon: rewriteBrandingAsset(rawBranding.favicon)
	};
	return {
		workspaceSlug: workspace.slug,
		branding,
		groups,
		tabs,
		versions: filterUsefulVersions(getManifestVersions(manifest), summaries)
	};
}

export async function getPublicDocsHomePath(
	workspaceSlug: string,
	options: { bypassCache?: boolean } = {}
): Promise<string | null> {
	return runPublicInTenant(async () => {
		const context = await loadPublicManifestContext(workspaceSlug);
		if (!context) return null;
		const pages = await getCachedPublicSummaries(context, !options.bypassCache);
		if (pages.length === 0) return null;
		return context.workspace.homePath || 'home';
	});
}

export async function getPublicDocsShell(
	workspaceSlug: string,
	requestOrigin?: string,
	options: { bypassCache?: boolean } = {}
): Promise<PublicDocsShell | null> {
	return runPublicInTenant(async () => {
		const context = await loadPublicManifestContext(workspaceSlug);
		if (!context) return null;
		const useCache = !options.bypassCache;
		const summaries = await getCachedPublicSummaries(context, useCache);
		if (summaries.length === 0) return null;
		return getCachedPublicShell(context, summaries, requestOrigin, useCache);
	});
}

function resolveOpenApiHtmlForPage(
	page: PublicPageRecord,
	manifest: DocsManifest
): { html: string } | undefined {
	const openapi = manifest.openapi;
	if (!openapi) return undefined;
	let sourceInput: string | Record<string, unknown> | null = null;
	const ref = page.openapi?.trim();
	if (ref) {
		if (openapi.sources && openapi.sources[ref]) {
			sourceInput = openapi.sources[ref]!.content ?? openapi.sources[ref]!.spec ?? null;
		} else if (openapi.source === ref || !openapi.source) {
			sourceInput = openapi.content ?? openapi.spec ?? null;
		} else if (ref.startsWith('{') || ref.includes('\n') || ref.startsWith('openapi:')) {
			sourceInput = ref;
		}
	} else if (!openapi.page || openapi.page === page.path) {
		sourceInput = openapi.content ?? openapi.spec ?? null;
	}
	if (sourceInput === null) return undefined;
	try {
		const { html } = parseAndRenderOpenApiDocument(
			sourceInput as string | Record<string, unknown>
		);
		return { html };
	} catch {
		return undefined;
	}
}

function buildSeoMeta(
	page: PublicPageRecord,
	branding: DocsManifestBranding,
	workspaceSlug: string,
	origin: string
): PublicDocsSeoMeta {
	const base = getPublicSiteOrigin(origin);
	const canonicalUrl = `${base}${buildPublicDocsPagePath(workspaceSlug, page.path)}`;
	const description = collapseWhitespace(page.description) || `${page.title} - ${branding.name}`;
	return {
		title: `${page.title} · ${branding.name}`,
		description,
		canonicalUrl,
		ogType: 'article',
		ogUrl: canonicalUrl,
		ogSiteName: branding.name,
		twitterCard: 'summary',
		twitterTitle: `${page.title} · ${branding.name}`,
		twitterDescription: description,
		logo: branding.logo || branding.favicon || ''
	};
}

async function computePublicDocsPage(
	context: PublicDocsContext,
	normalizedPath: string,
	options: { origin?: string; version?: string | null; bypassCache?: boolean },
	siteOrigin: string
): Promise<PublicDocsPageResolution | null> {
	const { workspace, manifest } = context;
	if (isManifestPathExcluded(manifest, normalizedPath)) return null;
	const useCache = !options.bypassCache;
	const summaries = await getCachedPublicSummaries(context, useCache);
	const summaryExists = (path: string): boolean => summaries.some((page) => page.path === path);
	if (!summaryExists(normalizedPath)) return null;
	const redirectTarget = findManifestRedirect(manifest, normalizedPath);
	if (redirectTarget) {
		const safeTarget = resolveRedirectTargetFromSummaries(manifest, summaries, redirectTarget);
		if (!safeTarget) return null;
		return { redirectTo: buildPublicDocsPagePath(workspace.slug, safeTarget) };
	}
	const versions = filterUsefulVersions(getManifestVersions(manifest), summaries);
	const requestedVersionId = options.version ? normalizeSegment(options.version) : '';
	const currentVersion =
		versions.find((version) => version.id === requestedVersionId) ??
		versions.find((version) => version.isDefault) ??
		versions[0] ??
		null;
	let lookupPath = normalizedPath;
	if (
		currentVersion?.pathPrefix &&
		lookupPath !== currentVersion.pathPrefix &&
		!lookupPath.startsWith(`${currentVersion.pathPrefix}/`)
	) {
		const candidate = `${currentVersion.pathPrefix}/${lookupPath}`;
		if (!isManifestPathExcluded(manifest, candidate) && summaryExists(candidate)) {
			lookupPath = candidate;
		}
	}
	if (isManifestPathExcluded(manifest, lookupPath)) return null;
	if (!summaryExists(lookupPath)) return null;
	const finalRedirect = findManifestRedirect(manifest, lookupPath);
	if (finalRedirect) {
		const safeFinalTarget = resolveRedirectTargetFromSummaries(manifest, summaries, finalRedirect);
		if (!safeFinalTarget) return null;
		return { redirectTo: buildPublicDocsPagePath(workspace.slug, safeFinalTarget) };
	}
	const page = await findPublicPageByPath(lookupPath, workspace.slug);
	if (
		!page ||
		!canRead(anonymousReader(), {
			path: page.path,
			visibility: 'public',
			publishState: 'published'
		})
	) {
		return null;
	}
	const shell = await getCachedPublicShell(context, summaries, options.origin, useCache);
	if (!shell) return null;
	const snippets = await getWorkspaceDocsSnippetMap(workspace.slug);
	const rendered = renderPublicMarkdownDocument(page.content, workspace.slug, snippets, siteOrigin);
	const openapi = resolveOpenApiHtmlForPage(page, manifest);
	const branding = shell.branding;
	const meta = buildSeoMeta(page, branding, workspace.slug, siteOrigin);
	const etag = computePublicDocsEtag({
		contentRevision: context.workspace.contentRevision,
		workspaceSlug: workspace.slug,
		pagePath: page.path,
		organizationId: context.workspace.organizationId,
		workspaceId: context.workspace.id
	});
	return {
		etag,
		page: {
			workspaceSlug: workspace.slug,
			path: page.path,
			title: page.title,
			description: page.description,
			icon: page.icon ?? '',
			updatedAt: page.updatedAt,
			html: rendered.html,
			toc: rendered.toc,
			branding,
			shell,
			meta,
			...(openapi ? { openapi } : {}),
			versions,
			currentVersionId: currentVersion?.id ?? '',
			contextual: resolveManifestContextual(manifest),
			etag
		}
	};
}

export async function loadPublicDocsPage(
	workspaceSlug: string,
	pagePath: string,
	options: { origin?: string; version?: string | null; bypassCache?: boolean } = {}
): Promise<PublicDocsPageResolution | null> {
	return runPublicInTenant(async () => {
		const context = await loadPublicManifestContext(workspaceSlug);
		if (!context) return null;
		const normalizedPath = normalizePagePath(pagePath);
		if (!normalizedPath || !isValidPagePath(normalizedPath)) return null;
		const siteOrigin = getPublicSiteOrigin(options.origin);
		const buildId = process.env.APP_BUILD_ID ?? process.env.BUILD_ID ?? 'dev';
		const key = buildCacheKey([
			'public',
			'page',
			context.workspace.organizationId,
			context.workspace.id,
			context.workspace.contentRevision,
			context.workspace.slug,
			normalizedPath,
			options.version ?? '',
			siteOrigin,
			buildId
		]);
		const compute = () => computePublicDocsPage(context, normalizedPath, options, siteOrigin);
		if (options.bypassCache) return compute();
		return cacheGetOrSet(key, PUBLIC_DOCS_CACHE_TTL_MS, compute);
	});
}

export interface PublicDocsSearchResult {
	path: string;
	title: string;
	description: string;
	snippet: string;
}

/** Public docs search over exposed pages only (manifest exclude rules applied). */
export async function searchPublicDocs(
	workspaceSlug: string,
	query: string,
	limit = 20,
	options: { bypassCache?: boolean } = {}
): Promise<PublicDocsSearchResult[]> {
	void options;
	return runPublicInTenant(async () => {
	const pages = await listExposedPublicPages(workspaceSlug);
	const normalizedQuery = collapseWhitespace(query).toLowerCase();
	if (!normalizedQuery) return [];
	const max = Math.min(Math.max(limit, 1), 50);
	const results: PublicDocsSearchResult[] = [];
	for (const page of pages) {
		const haystack = `${page.title} ${page.description} ${page.content}`.toLowerCase();
		const index = haystack.indexOf(normalizedQuery);
		if (index < 0) continue;
		const flatContent = collapseWhitespace(page.content);
		const contentIndex = flatContent.toLowerCase().indexOf(normalizedQuery);
		const start = Math.max(0, contentIndex - 80);
		const snippet =
			contentIndex >= 0
				? flatContent.slice(start, start + 200)
				: collapseWhitespace(page.description || page.title).slice(0, 200);
		results.push({
			path: page.path,
			title: page.title,
			description: page.description,
			snippet
		});
		if (results.length >= max) break;
	}
	return results;
	});
}

/** Markdown link index for all visibility=public published pages in one workspace. */
export async function buildLlmsTxt(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	origin = '',
	options: { bypassCache?: boolean } = {}
): Promise<string> {
	return runPublicInTenant(async () => {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	const context = slug ? await loadPublicManifestContext(slug) : null;
	const pages: PublicPageSummaryRecord[] = context
		? await getCachedPublicSummaries(context, !options.bypassCache)
		: [];
	const lines: string[] = [
		'# Lolobase Wiki',
		'',
		'> Public documentation index for AI agents and LLM tools.',
		''
	];
	if (slug) lines.push(`Workspace: \`${slug}\``, '');
	if (pages.length === 0) {
		lines.push('_No public pages are available in this workspace._', '');
		return lines.join('\n');
	}
	lines.push('## Pages', '');
	for (const page of pages) {
		const title = escapeMarkdownLabel(page.title || page.path);
		const url = buildPageUrl(origin, slug, page.path);
		const description = collapseWhitespace(page.description);
		lines.push(description ? `- [${title}](${url}): ${description}` : `- [${title}](${url})`);
	}
	lines.push('');
	return lines.join('\n');
	});
}

/** Merged full Markdown for all visibility=public published pages in one workspace. */
export async function buildLlmsFullTxt(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	origin = '',
	options: { bypassCache?: boolean } = {}
): Promise<string> {
	return runPublicInTenant(async () => {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	const pages = slug ? await listExposedPublicPages(slug) : [];
	const snippets = slug ? await getWorkspaceDocsSnippetMap(slug) : {};
	const siteOrigin = getPublicSiteOrigin(origin);
	const lines: string[] = [
		'# Lolobase Wiki - Full Documentation',
		'',
		'> Merged Markdown documentation for AI agents and LLM tools.',
		''
	];
	if (slug) lines.push(`Workspace: \`${slug}\``, '');
	if (pages.length === 0) {
		lines.push('_No public pages are available in this workspace._', '');
		return lines.join('\n');
	}
	for (const page of pages) {
		const url = buildPageUrl(origin, slug, page.path);
		lines.push('---', '', `# ${collapseWhitespace(page.title) || page.path}`, '');
		if (collapseWhitespace(page.description)) {
			lines.push(`> ${collapseWhitespace(page.description)}`, '');
		}
		const renderedMarkdown = renderPublicMarkdownDocument(
			page.content,
			slug,
			snippets,
			siteOrigin
		).markdown;
		lines.push(`Source: [${page.path}](${url})`, '', renderedMarkdown.trimEnd(), '');
	}
	return lines.join('\n');
	});
}

/** Dynamic sitemap containing only public, published, non-excluded pages across workspaces. */
export async function buildSitemapXml(
	origin?: string,
	options: { bypassCache?: boolean } = {}
): Promise<string> {
	void options;
	return runPublicInTenant(async () => {
	const base = getPublicSiteOrigin(origin);
	const rows = await listAllPublicPagesWithWorkspace();
	const entries: Array<{ loc: string; lastmod: string }> = [];
	const seen = new Set<string>();
	for (const row of rows) {
		const workspaceSlug = resolvePublicWorkspaceSlug(row.workspaceSlug);
		if (!workspaceSlug) continue;
		const manifest = normalizeStoredDocsManifest(row.docsManifest);
		if (!manifest) continue;
		if (isManifestPathExcluded(manifest, row.path)) continue;
		if (
			!canRead(anonymousReader(), {
				path: row.path,
				visibility: 'public',
				publishState: 'published',
				workspaceSlug
			})
		) {
			continue;
		}
		const loc = `${base}${buildPublicDocsPagePath(workspaceSlug, row.path)}`;
		if (seen.has(loc)) continue;
		seen.add(loc);
		entries.push({ loc, lastmod: row.updatedAt });
	}
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
	];
	for (const entry of entries) {
		lines.push('  <url>');
		lines.push(`    <loc>${escapeXml(entry.loc)}</loc>`);
		lines.push(`    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
		lines.push('  </url>');
	}
	lines.push('</urlset>', '');
	return lines.join('\n');
	});
}

/** Product, public documentation endpoint, and MCP usage guide served at /skill.md. */
export function buildSkillMarkdown(origin = ''): string {
	const base = trimOrigin(origin) || 'http://localhost:3000';
	const endpointLines = AGENT_API_ENDPOINTS.map((endpoint) => {
		const auth =
			endpoint.auth === 'bearer' ? 'Bearer `wkb_...` token required' : 'No authentication required';
		const path =
			endpoint.method === 'GET' && endpoint.path === '/_mcp'
				? `${base}/_mcp`
				: endpoint.path === '/_mcp'
					? '/_mcp'
					: endpoint.path === '/w/{workspace}/{path}.md'
						? '/w/{workspace}/{path}.md'
						: `${base}${endpoint.path}`;
		return `- \`${endpoint.method} ${path}\` - ${endpoint.description} (${auth})`;
	}).join('\n');

	return `# Lolobase Agent Skill

Lolobase is a local-first Wiki Knowledge Base backed by SvelteKit and PostgreSQL. It stores Markdown pages in hierarchical path slugs, renders Mermaid/KaTeX/PlantUML/Kroki diagrams and Excalidraw embeds, links pages through \`[[wikilinks]]\` and a Knowledge Graph, keeps version history, comments, inline annotations, edit approvals, tags, lightweight notes, Kanban boards, and workspace-scoped RBAC.

## Product Capabilities

- **Public documentation for agents**: read-only, unauthenticated Markdown endpoints expose only \`visibility=public\` pages in one workspace.
- **Workspace isolation**: every public endpoint is scoped to the \`default\` workspace unless an explicit valid \`?workspace=<slug>\` is supplied; private/internal metadata and secrets are never returned.
- **Canonical Markdown**: each public page has a raw \`.md\` URL; all non-public or missing pages return a uniform \`404\` response.
- **MCP for AI agents**: Streamable HTTP JSON-RPC 2.0 server at \`${base}/_mcp\` with scoped bearer tokens, workspace isolation, RBAC visibility rules, page rules, resources, prompts, and authoring tools.
- **Rich authoring**: Markdown, \`[[path/to/page]]\` wikilinks, Mermaid, KaTeX, PlantUML, Kroki diagrams, Excalidraw, Kanban/Note embeds, tags, history/diffs, comments, and approvals.

## Public Documentation Endpoints

${endpointLines}

### Usage Examples

\`\`\`bash
curl -s ${base}/llms.txt
curl -s "${base}/llms-full.txt?workspace=${DEFAULT_WORKSPACE_SLUG}"
curl -s ${base}/skill.md
curl -s ${base}/w/${DEFAULT_WORKSPACE_SLUG}/<page/path>.md
\`\`\`

### MCP Endpoint

- URL: \`${base}/_mcp\`
- Transport: Streamable HTTP JSON-RPC 2.0 (POST JSON-RPC requests, \`Authorization: Bearer wkb_...\`).
- Issue a token in \`${base}/_tokens\`; plaintext tokens are shown once and stored as SHA-256 hashes.
- Token scopes and the owner's live workspace RBAC role are both enforced on every call.
- Recommended discovery flow: \`list_api_endpoints\`, \`list_nav_tree\`, \`search_docs\`, \`get_page_by_slug\`, \`get_agent_guide\`, then read/write tools as permitted.

## MCP Usage Guide

1. **Connect** an MCP client (Claude Code, Cursor, VS Code, or custom HTTP client) to \`${base}/_mcp\` with \`Authorization: Bearer <your wkb_ token>\`.
2. **Discover** available tools with \`tools/list\` and read the server instructions or call \`get_agent_guide\`.
3. **Read before write**: use \`list_nav_tree\`, \`search_docs\`, \`list_pages\`, \`search_pages\`, \`get_page_by_slug\`, \`get_page\`, \`get_knowledge_graph\`, and \`list_api_endpoints\`. All reads enforce the token workspace, visibility, and RBAC page rules.
4. **Author**: use \`create_page\` / \`update_page\` (requires \`mcp:write\` + \`pages:write\`), \`add_comment\`, notes tools, Kanban tools, or \`submit_edit_proposal\` for human review in \`${base}/_reviews\`.
5. **Paths**: lowercase slash-separated slugs without a leading slash or extension (for example \`guides/getting-started\`). Use \`[[target/path|Label]]\` to connect graph edges.

### MCP Tools

- **Read**: ${MCP_TOOL_READ_LIST}
- **Write**: ${MCP_TOOL_WRITE_LIST}
- **Prompts**: ${MCP_PROMPTS.map((prompt) => `\`${prompt.name}\``).join(', ')}
- **Resources**: \`wiki://<workspace>/<path>\` and \`wiki://_guide/agent-instructions\`

### Authoring Playbook

${buildWikiKbSkillMarkdown(`${base}/_mcp`)}
`;
}

const MCP_TOOL_READ_LIST =
	'\`get_agent_guide\`, \`list_pages\`, \`search_pages\`, \`get_page\`, \`search_docs\`, \`get_page_by_slug\`, \`list_nav_tree\`, \`list_api_endpoints\`, \`list_tags\`, \`get_knowledge_graph\`, \`get_page_comments\`, \`list_notes\`, \`get_note\`, \`list_kanban_boards\`, \`get_kanban_board\`';

const MCP_TOOL_WRITE_LIST =
	'\`create_page\`, \`update_page\`, \`add_comment\`, \`submit_edit_proposal\`, \`create_note\`, \`update_note\`, \`delete_note\`, \`create_kanban_task\`, \`update_kanban_task\`, \`move_kanban_task\`, \`delete_kanban_task\`';
