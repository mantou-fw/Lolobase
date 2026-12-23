import { and, asc, desc, eq, inArray, notInArray, or, sql } from 'drizzle-orm';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { anonymousReader, canRead } from '../../domain/page/page-access.js';
import { extractCjkBigrams } from '../../domain/search/fuzzy-search.js';
import { withTx } from '../db/client.js';
import {
	docChunks,
	pages,
	readerEscalations,
	type ReaderEscalationRow,
	type ReaderEscalationStatus
} from '../db/schema.js';
import { isValidUuid } from '../db/record-id.js';
import { recordEvent } from './events.repo.js';
import {
	findWorkspaceScope,
	openWorkspaceScope,
	requireWorkspaceIdBySlug
} from './workspace-scope.js';

export interface ReaderChunkMatch {
	pageId: string;
	pagePath: string;
	title: string;
	chunkIndex: number;
	content: string;
	heading: string;
	anchor: string;
	metadata: Record<string, unknown>;
	similarity: number;
}

export interface DocChunkIndexState {
	chunkIndex: number;
	contentHash: string;
	hasEmbedding: boolean;
}

export interface DocChunkInsert {
	pageId: string;
	pagePath: string;
	chunkIndex: number;
	heading: string;
	anchor: string;
	content: string;
	contentHash: string;
	tokenCount: number;
	embedding: number[];
	metadata: Record<string, unknown>;
}

export interface ApplyDocChunkReindexInput {
	workspaceSlug: string;
	/** When true, chunks for pages outside exposedPageIds are removed (full reindex). */
	pruneToExposedPageIds?: boolean;
	exposedPageIds?: string[];
	replacePageIds?: string[];
	removePagePaths?: string[];
	chunks?: DocChunkInsert[];
}

export interface DocChunkReindexWriteResult {
	deletedCount: number;
	insertedCount: number;
}

export interface ReaderEscalationEntry {
	id: string;
	workspaceId: string;
	question: string;
	pagePath: string;
	pageUrl: string;
	contact: string;
	status: ReaderEscalationStatus;
	createdAt: string;
}

function mapEscalation(row: ReaderEscalationRow, workspaceSlug: string): ReaderEscalationEntry {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		question: row.question,
		pagePath: row.pagePath,
		pageUrl: row.pageUrl,
		contact: row.contact,
		status: row.status,
		createdAt: row.createdAt.toISOString()
	};
}

/** Lightweight existence/read-model queries avoid loading page content for validation/citations. */
export async function hasAnyPublicPublishedPage(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<boolean> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return false;
	const rows = await db
		.select({
			path: pages.slug,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published')
			)
		)
		.limit(10);
	return rows.some((row) =>
		canRead(anonymousReader(), {
			path: row.path,
			visibility: row.visibility,
			publishState: row.status,
			workspaceId: row.workspaceId,
			organizationId: row.organizationId ?? undefined
		})
	);
}

export async function listPublicReaderPageSummaries(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<Array<{ path: string; title: string }>> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const rows = await db
		.select({
			path: pages.slug,
			title: pages.title,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published')
			)
		)
		.orderBy(asc(pages.slug));
	return rows
		.filter((row) =>
			canRead(anonymousReader(), {
				path: row.path,
				visibility: row.visibility,
				publishState: row.status,
				workspaceId: row.workspaceId,
				organizationId: row.organizationId ?? undefined
			})
		)
		.map((row) => ({ path: row.path, title: row.title }));
}

/** Cosine-distance search with hard workspace + public visibility predicates. */
export async function searchPublicDocChunks(input: {
	workspaceSlug: string;
	queryEmbedding: number[];
	minSimilarity: number;
	limit: number;
	allowedPagePaths?: string[];
}): Promise<ReaderChunkMatch[]> {
	if (input.queryEmbedding.length === 0) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceSlug);
	if (!wsUuid) return [];
	const allowedPagePaths =
		input.allowedPagePaths === undefined
			? null
			: [...new Set(input.allowedPagePaths)].filter(Boolean);
	if (allowedPagePaths && allowedPagePaths.length === 0) return [];
	const vectorLiteral = `[${input.queryEmbedding.join(',')}]`;
	const distance = sql<number>`(${docChunks.embedding} <=> ${vectorLiteral}::vector)`;
	const similarity = sql<number>`(1 - (${docChunks.embedding} <=> ${vectorLiteral}::vector))::float8`;
	const rows = await db
		.select({
			pageId: docChunks.pageId,
			pagePath: pages.slug,
			title: pages.title,
			chunkIndex: docChunks.chunkIndex,
			content: docChunks.content,
			heading: docChunks.heading,
			anchor: docChunks.anchor,
			metadata: docChunks.metadata,
			similarity
		})
		.from(docChunks)
		.innerJoin(
			pages,
			and(eq(pages.id, docChunks.pageId), eq(pages.workspaceId, docChunks.workspaceId))
		)
		.where(
			and(
				eq(docChunks.workspaceId, wsUuid),
				eq(docChunks.visibility, 'public'),
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published'),
				sql`${docChunks.embedding} IS NOT NULL`,
				sql`(1 - (${docChunks.embedding} <=> ${vectorLiteral}::vector)) >= ${input.minSimilarity}`,
				...(allowedPagePaths ? [inArray(pages.slug, allowedPagePaths)] : [])
			)
		)
		.orderBy(asc(distance))
		.limit(Math.min(Math.max(Math.floor(input.limit), 1), 100));
	return rows
		.filter((row) =>
			canRead(anonymousReader(), {
				path: row.pagePath,
				visibility: 'public',
				publishState: 'published',
				workspaceId: wsUuid
			})
		)
		.map((row) => ({
			pageId: row.pageId,
			pagePath: row.pagePath,
			title: row.title,
			chunkIndex: row.chunkIndex,
			content: row.content,
			heading: row.heading,
			anchor: row.anchor,
			metadata:
				row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
					? row.metadata
					: {},
			similarity: Number(row.similarity) || 0
		}));
}

export async function listDocChunkIndexState(
	pageId: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<DocChunkIndexState[]> {
	if (!isValidUuid(pageId)) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const rows = await db
		.select({
			chunkIndex: docChunks.chunkIndex,
			contentHash: docChunks.contentHash,
			hasEmbedding: sql<number>`CASE WHEN ${docChunks.embedding} IS NULL THEN 0 ELSE 1 END::int`
		})
		.from(docChunks)
		.where(and(eq(docChunks.workspaceId, wsUuid), eq(docChunks.pageId, pageId)))
		.orderBy(asc(docChunks.chunkIndex));
	return rows.map((row) => ({
		chunkIndex: row.chunkIndex,
		contentHash: row.contentHash,
		hasEmbedding: Number(row.hasEmbedding) > 0
	}));
}

export async function applyDocChunkReindex(
	input: ApplyDocChunkReindexInput
): Promise<DocChunkReindexWriteResult> {
	const now = new Date();
	const result = await withTx(async (tx) => {
		const wsUuid = await requireWorkspaceIdBySlug(tx, input.workspaceSlug);
		let deletedCount = 0;
		const exposedPageIds = [
			...new Set((input.exposedPageIds ?? []).filter((id) => isValidUuid(id)))
		];
		if (input.pruneToExposedPageIds) {
			const deleted = exposedPageIds.length
				? await tx
						.delete(docChunks)
						.where(
							and(
								eq(docChunks.workspaceId, wsUuid),
								notInArray(docChunks.pageId, exposedPageIds)
							)
						)
						.returning({ id: docChunks.id })
				: await tx
						.delete(docChunks)
						.where(eq(docChunks.workspaceId, wsUuid))
						.returning({ id: docChunks.id });
			deletedCount += deleted.length;
		}
		const replacePageIds = [
			...new Set((input.replacePageIds ?? []).filter((id) => isValidUuid(id)))
		];
		if (replacePageIds.length > 0) {
			const deleted = await tx
				.delete(docChunks)
				.where(
					and(
						eq(docChunks.workspaceId, wsUuid),
						inArray(docChunks.pageId, replacePageIds)
					)
				)
				.returning({ id: docChunks.id });
			deletedCount += deleted.length;
		}
		const removePagePaths = [...new Set((input.removePagePaths ?? []).filter(Boolean))];
		if (removePagePaths.length > 0) {
			const deleted = await tx
				.delete(docChunks)
				.where(
					and(
						eq(docChunks.workspaceId, wsUuid),
						inArray(docChunks.pagePath, removePagePaths)
					)
				)
				.returning({ id: docChunks.id });
			deletedCount += deleted.length;
		}
		const chunkRows = (input.chunks ?? []).filter(
			(chunk) => isValidUuid(chunk.pageId) && chunk.embedding.length > 0
		);
		if (chunkRows.length > 0) {
			await tx.insert(docChunks).values(
				chunkRows.map((chunk) => ({
					workspaceId: wsUuid,
					pageId: chunk.pageId,
					pagePath: chunk.pagePath,
					chunkIndex: chunk.chunkIndex,
					heading: chunk.heading,
					anchor: chunk.anchor,
					content: chunk.content,
					contentHash: chunk.contentHash,
					tokenCount: chunk.tokenCount,
					embedding: chunk.embedding,
					visibility: 'public' as const,
					metadata: chunk.metadata,
					createdAt: now,
					updatedAt: now
				}))
			);
		}
		return { deletedCount, insertedCount: chunkRows.length };
	});
	return result;
}

export async function listDocChunksByWorkspace(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<
	Array<{
		pageId: string;
		pagePath: string;
		chunkIndex: number;
		heading: string;
		anchor: string;
		contentHash: string;
		hasEmbedding: boolean;
		visibility: string;
	}>
> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const rows = await db
		.select({
			pageId: docChunks.pageId,
			pagePath: docChunks.pagePath,
			chunkIndex: docChunks.chunkIndex,
			heading: docChunks.heading,
			anchor: docChunks.anchor,
			contentHash: docChunks.contentHash,
			hasEmbedding: sql<number>`CASE WHEN ${docChunks.embedding} IS NULL THEN 0 ELSE 1 END::int`,
			visibility: docChunks.visibility
		})
		.from(docChunks)
		.where(eq(docChunks.workspaceId, wsUuid))
		.orderBy(asc(docChunks.pagePath), asc(docChunks.chunkIndex));
	return rows.map((row) => ({
		...row,
		hasEmbedding: Number(row.hasEmbedding) > 0
	}));
}

/** One recall hit before RRF fusion: a heading-level chunk or a whole page. */
export interface ReaderSearchCandidate {
	source: 'chunk' | 'page';
	/** Stable fusion key (chunk UUID or page UUID). */
	id: string;
	pageId: string;
	pagePath: string;
	title: string;
	heading: string;
	headingPath: string[];
	anchor: string;
	content: string;
	chunkIndex: number;
	/** Frontmatter `boost` weight (parsed, clamped, default 1). */
	boost: number;
}

export interface ReaderSearchRecallInput {
	workspaceSlug: string;
	query: string;
	/** When provided, only these page paths may participate (already exposure-filtered). */
	allowedPagePaths?: string[];
	/** Per-recall candidate cap (default 50, max 200). */
	limit?: number;
}

export interface ReaderVectorRecallInput extends ReaderSearchRecallInput {
	queryEmbedding: number[];
}

const SEARCH_RECALL_DEFAULT_LIMIT = 50;
const SEARCH_RECALL_MAX_LIMIT = 200;
const FRONTMATTER_BOOST_MAX = 10;

/** Parse frontmatter `boost` defensively (never throws on non-numeric JSON values). */
export function parseFrontmatterBoost(raw: unknown): number {
	const parsed = typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? '').trim());
	if (!Number.isFinite(parsed) || parsed <= 0) return 1;
	return Math.min(Math.max(parsed, 0.1), FRONTMATTER_BOOST_MAX);
}

function recallLimit(input: { limit?: number }): number {
	const raw = Number.isFinite(input.limit) ? Math.floor(input.limit!) : SEARCH_RECALL_DEFAULT_LIMIT;
	return Math.min(Math.max(raw, 1), SEARCH_RECALL_MAX_LIMIT);
}

function normalizeAllowedPaths(allowedPagePaths?: string[]): string[] | null {
	if (allowedPagePaths === undefined) return null;
	return [...new Set(allowedPagePaths.filter((path) => typeof path === 'string' && path))];
}

function escapeLikePattern(value: string): string {
	return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * Explicit `ARRAY[$1, $2, ...]::text[]` constructor. Drizzle expands a bare JS
 * array into a parenthesized row expression, which PostgreSQL cannot cast to
 * text[] ("cannot cast type record to text[]").
 */
function textArrayParameter(values: readonly string[]) {
	if (values.length === 0) return sql`ARRAY[]::text[]`;
	return sql`ARRAY[${sql.join(
		values.map((value) => sql`${value}`),
		sql`, `
	)}]::text[]`;
}

function headingPathFromMetadata(metadata: unknown, heading: string): string[] {
	const raw =
		metadata && typeof metadata === 'object' && !Array.isArray(metadata)
			? (metadata as Record<string, unknown>).headingPath
			: undefined;
	if (Array.isArray(raw)) {
		return raw.filter((item): item is string => typeof item === 'string' && item.length > 0);
	}
	return heading
		.split(' > ')
		.map((item) => item.trim())
		.filter(Boolean);
}

function chunkVisibilityConditions(wsUuid: string, allowed: string[] | null) {
	return [
		eq(docChunks.workspaceId, wsUuid),
		eq(docChunks.visibility, 'public'),
		eq(pages.workspaceId, wsUuid),
		eq(pages.visibility, 'public'),
		eq(pages.status, 'published'),
		// One array parameter instead of a 1,000-element IN list keeps
		// planning/execution cheap on large public workspaces.
		...(allowed ? [sql`${pages.slug} = ANY(${sql.param(allowed)}::text[])`] : [])
	];
}

function pageVisibilityConditions(wsUuid: string, allowed: string[] | null) {
	return [
		eq(pages.workspaceId, wsUuid),
		eq(pages.visibility, 'public'),
		eq(pages.status, 'published'),
		...(allowed ? [sql`${pages.slug} = ANY(${sql.param(allowed)}::text[])`] : [])
	];
}

function chunkCandidateColumns() {
	return {
		id: docChunks.id,
		pageId: docChunks.pageId,
		pagePath: pages.slug,
		title: pages.title,
		heading: docChunks.heading,
		anchor: docChunks.anchor,
		content: docChunks.content,
		chunkIndex: docChunks.chunkIndex,
		metadata: docChunks.metadata,
		boost: sql<string | null>`${pages.frontmatter} ->> 'boost'`
	};
}

function pageCandidateColumns() {
	return {
		id: pages.id,
		pageId: pages.id,
		pagePath: pages.slug,
		title: pages.title,
		heading: pages.title,
		anchor: sql<string>`''`,
		content: pages.content,
		chunkIndex: sql<number>`0`,
		metadata: sql<Record<string, unknown>>`'{}'::jsonb`,
		boost: sql<string | null>`${pages.frontmatter} ->> 'boost'`
	};
}

function mapChunkCandidate(row: {
	id: string;
	pageId: string;
	pagePath: string;
	title: string;
	heading: string;
	anchor: string;
	content: string;
	chunkIndex: number;
	metadata: Record<string, unknown> | null;
	boost: string | null;
}): ReaderSearchCandidate {
	return {
		source: 'chunk',
		id: row.id,
		pageId: row.pageId,
		pagePath: row.pagePath,
		title: row.title,
		heading: row.heading,
		headingPath: headingPathFromMetadata(row.metadata, row.heading),
		anchor: row.anchor,
		content: row.content,
		chunkIndex: row.chunkIndex,
		boost: parseFrontmatterBoost(row.boost)
	};
}

function mapPageCandidate(row: {
	id: string;
	pageId: string;
	pagePath: string;
	title: string;
	heading: string;
	anchor: string;
	content: string;
	chunkIndex: number;
	metadata: Record<string, unknown>;
	boost: string | null;
}): ReaderSearchCandidate {
	return {
		source: 'page',
		id: row.id,
		pageId: row.pageId,
		pagePath: row.pagePath,
		title: row.title,
		heading: row.heading,
		headingPath: [],
		anchor: '',
		content: row.content,
		chunkIndex: row.chunkIndex,
		boost: parseFrontmatterBoost(row.boost)
	};
}

/** True when at least one public/published page has indexed chunks (hybrid mode). */
export async function hasPublicDocChunks(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<boolean> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return false;
	const rows = await db
		.select({ id: docChunks.id })
		.from(docChunks)
		.innerJoin(
			pages,
			and(eq(pages.id, docChunks.pageId), eq(pages.workspaceId, docChunks.workspaceId))
		)
		.where(and(...chunkVisibilityConditions(wsUuid, null)))
		.limit(1);
	return rows.length > 0;
}

/** FTS recall over trigger-maintained doc_chunks.search_vector. */
export async function searchDocChunkCandidatesFts(
	input: ReaderSearchRecallInput
): Promise<ReaderSearchCandidate[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceSlug);
	if (!wsUuid) return [];
	const allowed = normalizeAllowedPaths(input.allowedPagePaths);
	if (allowed && allowed.length === 0) return [];
	const tsQuery = sql`websearch_to_tsquery('simple', ${input.query})`;
	const rank = sql<number>`ts_rank(${docChunks.searchVector}, ${tsQuery})::float8`;
	const rows = await db
		.select(chunkCandidateColumns())
		.from(docChunks)
		.innerJoin(
			pages,
			and(eq(pages.id, docChunks.pageId), eq(pages.workspaceId, docChunks.workspaceId))
		)
		.where(
			and(
				...chunkVisibilityConditions(wsUuid, allowed),
				sql`${docChunks.searchVector} @@ ${tsQuery}`
			)
		)
		.orderBy(desc(rank), asc(pages.slug), asc(docChunks.chunkIndex))
		.limit(recallLimit(input));
	return rows.map(mapChunkCandidate);
}

/** Trigram + CJK bigram recall over doc_chunks heading/content. */
export async function searchDocChunkCandidatesLexical(
	input: ReaderSearchRecallInput
): Promise<ReaderSearchCandidate[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceSlug);
	if (!wsUuid) return [];
	const allowed = normalizeAllowedPaths(input.allowedPagePaths);
	if (allowed && allowed.length === 0) return [];
	const query = input.query;
	const bigrams = extractCjkBigrams(query);
	const expression = sql`(coalesce(${docChunks.heading}, '') || ' ' || ${docChunks.content})`;
	const likePattern = `%${escapeLikePattern(query)}%`;
	const likeHit = sql<boolean>`${expression} ILIKE ${likePattern}`;
	const bigramOverlap =
		bigrams.length > 0
			? sql<number>`(SELECT count(*)::int FROM unnest(${docChunks.contentBigrams}) AS b WHERE b = ANY(${textArrayParameter(bigrams)}))`
			: sql<number>`0::int`;
	const trigram = sql<number>`word_similarity(${query}, ${expression})::float8`;
	const score = sql<number>`(${trigram} + ${bigramOverlap} * 0.5 + CASE WHEN ${likeHit} THEN 0.25 ELSE 0 END)::float8`;
	const matchConditions = [
		sql`word_similarity(${query}, ${expression}) >= 0.35`,
		sql`${expression} <% ${query}`,
		likeHit,
		// Array overlap (not the per-row unnest count) keeps the CJK bigram
		// predicate indexable by doc_chunks_content_bigrams_gin_idx.
		...(bigrams.length > 0 ? [sql`${docChunks.contentBigrams} && ${textArrayParameter(bigrams)}`] : [])
	];
	const rows = await db
		.select(chunkCandidateColumns())
		.from(docChunks)
		.innerJoin(
			pages,
			and(eq(pages.id, docChunks.pageId), eq(pages.workspaceId, docChunks.workspaceId))
		)
		.where(and(...chunkVisibilityConditions(wsUuid, allowed), or(...matchConditions)))
		.orderBy(desc(score), asc(pages.slug), asc(docChunks.chunkIndex))
		.limit(recallLimit(input));
	return rows.map(mapChunkCandidate);
}

/** pgvector cosine recall (only callable when an embedding provider produced a query vector). */
export async function searchDocChunkCandidatesVector(
	input: ReaderVectorRecallInput
): Promise<ReaderSearchCandidate[]> {
	if (!Array.isArray(input.queryEmbedding) || input.queryEmbedding.length === 0) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceSlug);
	if (!wsUuid) return [];
	const allowed = normalizeAllowedPaths(input.allowedPagePaths);
	if (allowed && allowed.length === 0) return [];
	const vectorLiteral = `[${input.queryEmbedding.join(',')}]`;
	const distance = sql<number>`(${docChunks.embedding} <=> ${vectorLiteral}::vector)`;
	const rows = await db
		.select(chunkCandidateColumns())
		.from(docChunks)
		.innerJoin(
			pages,
			and(eq(pages.id, docChunks.pageId), eq(pages.workspaceId, docChunks.workspaceId))
		)
		.where(
			and(
				...chunkVisibilityConditions(wsUuid, allowed),
				sql`${docChunks.embedding} IS NOT NULL`
			)
		)
		.orderBy(asc(distance), asc(pages.slug), asc(docChunks.chunkIndex))
		.limit(recallLimit(input));
	return rows.map(mapChunkCandidate);
}

/** Page-level FTS recall used as the 2-way lexical fallback before any chunks exist. */
export async function searchPublicPageCandidatesFts(
	input: ReaderSearchRecallInput
): Promise<ReaderSearchCandidate[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceSlug);
	if (!wsUuid) return [];
	const allowed = normalizeAllowedPaths(input.allowedPagePaths);
	if (allowed && allowed.length === 0) return [];
	const tsQuery = sql`websearch_to_tsquery('simple', ${input.query})`;
	const rank = sql<number>`ts_rank(${pages.searchVector}, ${tsQuery})::float8`;
	const rows = await db
		.select(pageCandidateColumns())
		.from(pages)
		.where(
			and(...pageVisibilityConditions(wsUuid, allowed), sql`${pages.searchVector} @@ ${tsQuery}`)
		)
		.orderBy(desc(rank), asc(pages.slug))
		.limit(recallLimit(input));
	return rows.map(mapPageCandidate);
}

/** Page-level trigram + CJK bigram recall for the pre-index lexical fallback. */
export async function searchPublicPageCandidatesLexical(
	input: ReaderSearchRecallInput
): Promise<ReaderSearchCandidate[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceSlug);
	if (!wsUuid) return [];
	const allowed = normalizeAllowedPaths(input.allowedPagePaths);
	if (allowed && allowed.length === 0) return [];
	const query = input.query;
	const bigrams = extractCjkBigrams(query);
	const expression = sql`(coalesce(${pages.title}, '') || ' ' || coalesce(${pages.description}, '') || ' ' || ${pages.content})`;
	const likePattern = `%${escapeLikePattern(query)}%`;
	const likeHit = sql<boolean>`${expression} ILIKE ${likePattern}`;
	const bigramOverlap =
		bigrams.length > 0
			? sql<number>`(SELECT count(*)::int FROM unnest(lolobase_cjk_bigrams(${expression})) AS b WHERE b = ANY(${textArrayParameter(bigrams)}))`
			: sql<number>`0::int`;
	const trigram = sql<number>`word_similarity(${query}, ${expression})::float8`;
	const score = sql<number>`(${trigram} + ${bigramOverlap} * 0.5 + CASE WHEN ${likeHit} THEN 0.25 ELSE 0 END)::float8`;
	const matchConditions = [
		sql`word_similarity(${query}, ${expression}) >= 0.35`,
		sql`${expression} <% ${query}`,
		likeHit,
		...(bigrams.length > 0 ? [sql`${bigramOverlap} > 0`] : [])
	];
	const rows = await db
		.select(pageCandidateColumns())
		.from(pages)
		.where(and(...pageVisibilityConditions(wsUuid, allowed), or(...matchConditions)))
		.orderBy(desc(score), asc(pages.slug))
		.limit(recallLimit(input));
	return rows.map(mapPageCandidate);
}

export async function insertReaderEscalation(input: {
	workspaceId?: string;
	question: string;
	pagePath?: string;
	pageUrl?: string;
	contact?: string;
}): Promise<ReaderEscalationEntry> {
	const workspaceSlug = input.workspaceId ?? DEFAULT_WORKSPACE_SLUG;
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceSlug);
	const [created] = await db
		.insert(readerEscalations)
		.values({
			workspaceId: wsUuid,
			question: input.question,
			pagePath: input.pagePath ?? '',
			pageUrl: input.pageUrl ?? '',
			contact: input.contact ?? '',
			status: 'open',
			createdAt: new Date()
		})
		.returning();
	if (!created) throw new Error('Failed to record reader handoff');
	await recordEvent({
		workspaceSlug,
		type: 'reader_escalation',
		actorKind: 'human',
		actorId: null,
		path: created.pagePath ?? '',
		meta: { status: created.status }
	});
	return mapEscalation(created, workspaceSlug);
}

export async function listReaderEscalations(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	limit = 50
): Promise<ReaderEscalationEntry[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(readerEscalations)
		.where(eq(readerEscalations.workspaceId, wsUuid))
		.orderBy(desc(readerEscalations.createdAt))
		.limit(Math.min(Math.max(Math.floor(limit), 1), 200));
	return rows.map((row) => mapEscalation(row, workspaceSlug));
}

export async function findReaderEscalationById(
	id: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<ReaderEscalationEntry | null> {
	if (!isValidUuid(id)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceSlug);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(readerEscalations)
		.where(and(eq(readerEscalations.workspaceId, wsUuid), eq(readerEscalations.id, id)))
		.limit(1);
	return row ? mapEscalation(row, workspaceSlug) : null;
}

