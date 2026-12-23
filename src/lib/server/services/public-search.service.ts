import {
	getManifestNavTabs,
	getManifestVersions,
	type DocsManifest
} from '../../domain/docs/docs-manifest.js';
import { formatSegmentLabel, normalizeSegment } from '../../domain/page/page-path.js';
import {
	extractContextSnippet,
	tokenizeSearchQuery
} from '../../domain/search/fuzzy-search.js';
import { DEFAULT_RRF_K, reciprocalRankFusion } from '../../domain/search/rrf.js';
import { buildCacheKey, cacheGetOrSet } from '../cache/cache-store.js';
import {
	clampPublicSearchLimit,
	normalizePublicSearchQuery,
	resolvePublicSearchLimits
} from '../config/public-search-config.js';
import { isEmbeddingConfigured, type ReaderProviderConfig } from '../config/reader-config.js';
import {
	hasPublicDocChunks,
	searchDocChunkCandidatesFts,
	searchDocChunkCandidatesLexical,
	searchDocChunkCandidatesVector,
	searchPublicPageCandidatesFts,
	searchPublicPageCandidatesLexical,
	type ReaderSearchCandidate
} from '../repositories/reader.repo.js';
import {
	recordPublicSearchClickTelemetry,
	recordPublicSearchTelemetry,
	type PublicSearchActorKind
} from '../repositories/search.repo.js';
import {
	getPublicExposedPageSummaries,
	getPublicWorkspaceCacheContext
} from './public-docs.service.js';
import { embedTexts, getReaderProviderConfig, ReaderProviderError } from './reader-provider.service.js';

export interface PublicSearchResultItem {
	path: string;
	anchor: string;
	title: string;
	breadcrumb: string;
	snippet: string;
	score: number;
}

export interface PublicHybridSearchInput {
	workspaceSlug: string;
	query: string;
	version?: string | null;
	tab?: string | null;
	lang?: string | null;
	limit?: number | string | null;
	/** Authenticated callers bypass shared L1/L2 caches (AMB-P1-1 / AMB-3). */
	bypassCache?: boolean;
	userId?: string | null;
	userAgent?: string | null;
	/** Disable only in tests that assert pure cache/ranking behavior. */
	recordTelemetry?: boolean;
	config?: ReaderProviderConfig;
	fetchImpl?: typeof fetch;
}

export interface PublicHybridSearchOutcome {
	results: PublicSearchResultItem[];
	durationMs: number;
	actorKind: PublicSearchActorKind;
	/** True when the pgvector recall path participated in RRF. */
	usedVector: boolean;
}

const BOT_USER_AGENT_RE =
	/(bot|crawler|spider|slurp|bingpreview|headless|curl|wget|python-requests|python-httpx|node-fetch|go-http-client|ahrefs|semrush|gptbot|claudebot|ccbot|perplexitybot|applebot|yandex|baiduspider|petalbot|facebookexternalhit|twitterbot|linkedinbot)/i;

/** `bot` for known crawler user-agents, otherwise `human` (AMB-P1-8). */
export function resolveSearchActorKind(
	userAgent: string | null | undefined,
	userId?: string | null
): PublicSearchActorKind {
	if (userId) return 'human';
	return userAgent && BOT_USER_AGENT_RE.test(userAgent) ? 'bot' : 'human';
}

function matchesPathPrefix(pagePath: string, prefix: string): boolean {
	return pagePath === prefix || pagePath.startsWith(`${prefix}/`);
}

/**
 * `version` filter (AMB-P1-5): omitted/empty selects the default version,
 * unknown slugs select nothing. A version with `pathPrefix` restricts to that
 * subtree; the prefixless/default version excludes other versions' subtrees.
 */
export function applySearchVersionFilter(
	pagePaths: readonly string[],
	manifest: DocsManifest,
	rawVersion?: string | null
): string[] | null {
	const versions = getManifestVersions(manifest);
	const requested = normalizeSegment(rawVersion ?? '');
	if (versions.length === 0) return requested ? [] : [...pagePaths];
	const selected = requested
		? versions.find((version) => version.id === requested)
		: (versions.find((version) => version.isDefault) ?? versions[0]);
	if (!selected) return null;
	if (selected.pathPrefix) {
		return pagePaths.filter((pagePath) => matchesPathPrefix(pagePath, selected.pathPrefix));
	}
	const otherPrefixes = versions
		.filter((version) => version.id !== selected.id && version.pathPrefix)
		.map((version) => version.pathPrefix);
	return pagePaths.filter(
		(pagePath) => !otherPrefixes.some((prefix) => matchesPathPrefix(pagePath, prefix))
	);
}

/**
 * `tab` filter (AMB-P1-5): matches a manifest navigation tab by slug or label;
 * omitted/empty keeps every exposed tab, unknown tabs select nothing.
 */
export function applySearchTabFilter(
	pagePaths: readonly string[],
	manifest: DocsManifest,
	rawTab?: string | null
): string[] | null {
	const raw = (rawTab ?? '').trim();
	if (!raw) return [...pagePaths];
	const normalized = normalizeSegment(raw);
	const tabs = getManifestNavTabs(manifest);
	const tab = tabs.find(
		(entry) =>
			normalizeSegment(entry.title) === normalized ||
			entry.title.trim().toLowerCase() === raw.toLowerCase()
	);
	if (!tab) return null;
	const tabPaths = new Set<string>();
	for (const group of tab.groups) {
		for (const page of group.pages) tabPaths.add(page.path);
	}
	for (const page of tab.pages) tabPaths.add(page.path);
	return pagePaths.filter((pagePath) => tabPaths.has(pagePath));
}

/** Deterministic breadcrumb: parent path segments followed by the heading trail. */
export function buildSearchBreadcrumb(pagePath: string, headingPath: readonly string[]): string {
	const segments = pagePath.split('/').filter(Boolean);
	const parents = segments.slice(0, -1).map(formatSegmentLabel);
	const tail =
		headingPath.length > 0
			? [...headingPath]
			: [formatSegmentLabel(segments[segments.length - 1] ?? pagePath)];
	return [...parents, ...tail].join(' > ');
}

export function buildSearchSnippet(content: string, query: string): string {
	const terms = tokenizeSearchQuery(query).map((token) => token.value);
	return extractContextSnippet(content, '', terms).slice(0, 240);
}

async function tryQueryEmbedding(
	query: string,
	input: PublicHybridSearchInput
): Promise<number[] | null> {
	let config: ReaderProviderConfig;
	try {
		config = input.config ?? getReaderProviderConfig();
	} catch {
		return null;
	}
	if (!isEmbeddingConfigured(config)) return null;
	try {
		const [embedding] = await embedTexts([query], {
			config,
			...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {})
		});
		return embedding && embedding.length > 0 ? embedding : null;
	} catch (error) {
		// Automatic 2-way lexical fallback: never fail the search because the
		// embedding provider is down/unconfigured. Log only a safe error code.
		const code = error instanceof ReaderProviderError ? error.code : 'unexpected_error';
		console.warn(`[public-search] embedding unavailable (${code}); using lexical fallback`);
		return null;
	}
}

function embeddingCacheMode(input: PublicHybridSearchInput): string {
	try {
		const config = input.config ?? getReaderProviderConfig();
		return isEmbeddingConfigured(config) ? `vector:${config.embeddingModel}` : 'lexical';
	} catch {
		return 'lexical';
	}
}

/**
 * Public hybrid search (E3): 3-way RRF (k=60) over FTS, trigram/CJK bigram and
 * pgvector cosine recall with automatic 2-way lexical fallback. Returns null
 * only when the workspace/manifest is unknown (uniform 404 at the route).
 */
export async function searchPublicDocsHybrid(
	input: PublicHybridSearchInput
): Promise<PublicHybridSearchOutcome | null> {
	const startedAt = Date.now();
	const context = await getPublicWorkspaceCacheContext(input.workspaceSlug);
	if (!context) return null;
	const limits = resolvePublicSearchLimits();
	const query = normalizePublicSearchQuery(input.query);
	const limit = clampPublicSearchLimit(input.limit ?? null, limits);
	const actorKind = resolveSearchActorKind(input.userAgent, input.userId ?? null);
	const bypassCache = Boolean(input.bypassCache);

	if (!query) {
		return { results: [], durationMs: Date.now() - startedAt, actorKind, usedVector: false };
	}

	const compute = async (): Promise<{
		results: PublicSearchResultItem[];
		usedVector: boolean;
	}> => {
		const exposed = await getPublicExposedPageSummaries(context.slug, { bypassCache });
		const versionFiltered = applySearchVersionFilter(
			exposed.map((page) => page.path),
			context.manifest,
			input.version
		);
		if (versionFiltered === null) return { results: [], usedVector: false };
		const allowedPagePaths = applySearchTabFilter(
			versionFiltered,
			context.manifest,
			input.tab
		);
		if (allowedPagePaths === null || allowedPagePaths.length === 0) {
			return { results: [], usedVector: false };
		}

		const chunkMode = await hasPublicDocChunks(context.slug);
		const recallInput = {
			workspaceSlug: context.slug,
			query,
			allowedPagePaths,
			limit: Math.max(limit * 4, 60)
		};
		const lists: ReaderSearchCandidate[][] = [];
		let usedVector = false;
		if (chunkMode) {
			const [fts, lexical] = await Promise.all([
				searchDocChunkCandidatesFts(recallInput),
				searchDocChunkCandidatesLexical(recallInput)
			]);
			lists.push(fts, lexical);
			const queryEmbedding = await tryQueryEmbedding(query, input);
			if (queryEmbedding) {
				lists.push(
					await searchDocChunkCandidatesVector({ ...recallInput, queryEmbedding })
				);
				usedVector = true;
			}
		} else {
			const [fts, lexical] = await Promise.all([
				searchPublicPageCandidatesFts(recallInput),
				searchPublicPageCandidatesLexical(recallInput)
			]);
			lists.push(fts, lexical);
		}

		const fused = reciprocalRankFusion(
			lists.map((items) => ({ items })),
			(candidate) => candidate.id,
			{ k: DEFAULT_RRF_K }
		);
		const boosted = fused
			.map((entry) => ({ candidate: entry.item, score: entry.score * entry.item.boost }))
			.sort(
				(a, b) =>
					b.score - a.score ||
					a.candidate.pagePath.localeCompare(b.candidate.pagePath) ||
					a.candidate.chunkIndex - b.candidate.chunkIndex ||
					a.candidate.id.localeCompare(b.candidate.id)
			);
		const seen = new Set<string>();
		const results: PublicSearchResultItem[] = [];
		for (const entry of boosted) {
			const dedupeKey = `${entry.candidate.pagePath}#${entry.candidate.anchor}`;
			if (seen.has(dedupeKey)) continue;
			seen.add(dedupeKey);
			results.push({
				path: entry.candidate.pagePath,
				anchor: entry.candidate.anchor,
				title: entry.candidate.title,
				breadcrumb: buildSearchBreadcrumb(
					entry.candidate.pagePath,
					entry.candidate.headingPath
				),
				snippet: buildSearchSnippet(entry.candidate.content, query),
				score: Math.round(entry.score * 1_000_000) / 1_000_000
			});
			if (results.length >= limit) break;
		}
		return { results, usedVector };
	};

	let outcome: { results: PublicSearchResultItem[]; usedVector: boolean };
	if (bypassCache) {
		outcome = await compute();
	} else {
		const key = buildCacheKey([
			'public',
			'search',
			context.orgId,
			context.workspaceId,
			context.contentRevision,
			context.slug,
			query,
			normalizeSegment(input.version ?? ''),
			normalizeSegment(input.tab ?? ''),
			normalizeSegment(input.lang ?? ''),
			embeddingCacheMode(input),
			limit
		]);
		outcome = await cacheGetOrSet(key, limits.cacheTtlMs, compute);
	}
	const durationMs = Date.now() - startedAt;

	if (input.recordTelemetry !== false) {
		try {
			await recordPublicSearchTelemetry({
				orgId: context.orgId,
				workspaceId: context.workspaceId,
				workspaceSlug: context.slug,
				userId: input.userId ?? null,
				query,
				resultCount: outcome.results.length,
				zeroResult: outcome.results.length === 0,
				durationMs,
				actorKind
			});
		} catch {
			// Analytics must never break the reader-facing search response.
			console.warn('[public-search] telemetry write failed');
		}
	}

	return {
		results: outcome.results,
		durationMs,
		actorKind,
		usedVector: outcome.usedVector
	};
}

export interface PublicSearchClickInput {
	workspaceSlug: string;
	path: string;
	anchor: string;
	position: number;
	query?: string;
	searchId?: string | null;
	userId?: string | null;
	userAgent?: string | null;
}

/**
 * Records an in-page search click only for exposed public pages. Unknown,
 * private, draft or excluded paths are a silent no-op so the endpoint never
 * becomes a page-existence oracle.
 */
export async function recordPublicSearchClick(input: PublicSearchClickInput): Promise<boolean> {
	const context = await getPublicWorkspaceCacheContext(input.workspaceSlug);
	if (!context) return false;
	const exposed = await getPublicExposedPageSummaries(context.slug, {
		bypassCache: Boolean(input.userId)
	});
	const page = exposed.find((entry) => entry.path === input.path);
	if (!page) return false;
	await recordPublicSearchClickTelemetry({
		orgId: context.orgId,
		workspaceId: context.workspaceId,
		workspaceSlug: context.slug,
		userId: input.userId ?? null,
		pageId: page.id,
		path: page.path,
		anchor: input.anchor,
		position: input.position,
		query: input.query,
		searchId: input.searchId ?? null,
		actorKind: resolveSearchActorKind(input.userAgent, input.userId ?? null)
	});
	return true;
}
