import { recordEvent } from './events.repo.js';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb as getBootstrappedDb } from '../db/bootstrap.js';
import { withTx } from '../db/client.js';
import { getTenantContext, runWithTenantContext } from '../db/tenant-context.js';
import { isValidUuid } from '../db/record-id.js';
import { DEFAULT_ORGANIZATION_ID } from './organization.repo.js';
import {
	pages,
	searchAnalytics,
	type PageVisibility,
	type SearchAnalyticsRow
} from '../db/schema.js';
import { findWorkspaceScope } from './workspace-scope.js';

export interface SearchPageCandidate {
	pageId: string;
	ftsRank: number;
	titleSimilarity: number;
	slugSimilarity: number;
	sqlScore: number;
}

export interface SearchPageCandidateInput {
	workspaceId: string;
	query: string;
	/** Include private pages (caller must hold pages:manage). */
	includePrivate?: boolean;
	limit?: number;
}

export interface RecordSearchAnalyticsInput {
	workspaceId: string;
	userId?: string | null;
	query: string;
	scope?: string;
	resultCount: number;
	zeroResult?: boolean;
	durationMs?: number | null;
	clickedPageId?: string | null;
}

export interface SearchAnalyticsEntry {
	id: string;
	workspaceId: string;
	query: string;
	scope: string;
	resultCount: number;
	zeroResult: boolean;
	durationMs: number | null;
	createdAt: string;
}

function escapeLikePattern(value: string): string {
	return value.replace(/[\\%_]/g, '\\$&');
}

function mapAnalyticsRow(row: SearchAnalyticsRow, workspaceSlug: string): SearchAnalyticsEntry {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		query: row.query,
		scope: row.scope,
		resultCount: row.resultCount,
		zeroResult: row.zeroResult,
		durationMs: row.durationMs,
		createdAt: row.createdAt.toISOString()
	};
}

/**
 * PostgreSQL hybrid candidate query for a single workspace.
 *
 * Combines ts_rank over pages.search_vector (title/description/content/
 * frontmatter) with pg_trgm similarity + ILIKE boosts on title/slug. Visibility
 * filtering is enforced in SQL alongside workspace_id.
 */
export async function searchPageCandidates(
	input: SearchPageCandidateInput
): Promise<SearchPageCandidate[]> {
	const cleaned = input.query.trim();
	if (cleaned.length === 0) return [];

	const { db, workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceId);
	if (!wsUuid) return [];

	const likePattern = `%${escapeLikePattern(cleaned)}%`;
	const allowedVisibility: PageVisibility[] = input.includePrivate
		? ['public', 'workspace', 'private']
		: ['public', 'workspace'];

	const webTsQuery = sql`websearch_to_tsquery('simple', ${cleaned})`;
	const plainTsQuery = sql`plainto_tsquery('simple', ${cleaned})`;
	const ftsRankSql = sql<number>`greatest(
		ts_rank(${pages.searchVector}, ${webTsQuery}),
		ts_rank(${pages.searchVector}, ${plainTsQuery})
	)::float8`;
	const titleSimilaritySql = sql<number>`similarity(${pages.title}, ${cleaned})::float8`;
	const slugSimilaritySql = sql<number>`similarity(${pages.slug}, ${cleaned})::float8`;
	const scoreSql = sql<number>`(
		greatest(
			ts_rank(${pages.searchVector}, ${webTsQuery}),
			ts_rank(${pages.searchVector}, ${plainTsQuery})
		) * 20.0
		+ similarity(${pages.title}, ${cleaned}) * 8.0
		+ similarity(${pages.slug}, ${cleaned}) * 4.0
		+ CASE WHEN ${pages.title} ILIKE ${likePattern} THEN 6.0 ELSE 0.0 END
		+ CASE WHEN ${pages.slug} ILIKE ${likePattern} THEN 3.0 ELSE 0.0 END
	)::float8`;

	const matchCondition = sql`(
		${pages.searchVector} @@ ${webTsQuery}
		OR ${pages.searchVector} @@ ${plainTsQuery}
		OR ${pages.title} ILIKE ${likePattern}
		OR ${pages.slug} ILIKE ${likePattern}
		OR ${pages.title} % ${cleaned}
		OR ${pages.slug} % ${cleaned}
	)`;

	const candidateLimit = Math.min(Math.max((input.limit ?? 30) * 10, 200), 500);
	const rows = await db
		.select({
			pageId: pages.id,
			ftsRank: ftsRankSql,
			titleSimilarity: titleSimilaritySql,
			slugSimilarity: slugSimilaritySql,
			sqlScore: scoreSql
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				inArray(pages.visibility, allowedVisibility),
				matchCondition
			)
		)
		.orderBy(desc(scoreSql), desc(pages.updatedAt))
		.limit(candidateLimit);

	return rows.map((row) => ({
		pageId: row.pageId,
		ftsRank: Number(row.ftsRank) || 0,
		titleSimilarity: Number(row.titleSimilarity) || 0,
		slugSimilarity: Number(row.slugSimilarity) || 0,
		sqlScore: Number(row.sqlScore) || 0
	}));
}

async function resolveAnalyticsTenant(workspaceSlug: string): Promise<{
	orgId: string;
	source: 'session' | 'default' | 'url' | 'host';
}> {
	const current = getTenantContext();
	if (current?.orgId) return { orgId: current.orgId, source: current.source ?? 'session' };
	try {
		const db = await getBootstrappedDb();
		const result = await db.execute(
			sql`SELECT * FROM "lolobase_resolve_workspace_slug"(${workspaceSlug})`
		);
		const rows = result.rows as Array<{ organization_id?: string }>;
		if (rows.length === 1 && rows[0]?.organization_id && isValidUuid(rows[0].organization_id)) {
			return { orgId: rows[0].organization_id, source: 'default' };
		}
	} catch {
		// Fall back to default tenant when migration helper is unavailable.
	}
	return { orgId: DEFAULT_ORGANIZATION_ID, source: 'default' };
}

/** Records every search (including zero-result queries) in search_analytics. */
export async function recordSearchAnalytics(
	input: RecordSearchAnalyticsInput
): Promise<SearchAnalyticsEntry | null> {
	const tenant = await resolveAnalyticsTenant(input.workspaceId);
	return runWithTenantContext({ orgId: tenant.orgId, source: tenant.source }, () =>
		withTx(async (tx) => {
			const db = tx as unknown as Awaited<ReturnType<typeof getBootstrappedDb>>;
			const { workspaceId: wsUuid } = await findWorkspaceScope(input.workspaceId);
			if (!wsUuid) return null;
			const [created] = await db
				.insert(searchAnalytics)
				.values({
					workspaceId: wsUuid,
					userId: input.userId && isValidUuid(input.userId) ? input.userId : null,
					query: input.query,
					scope: input.scope ?? 'all',
					resultCount: input.resultCount,
					zeroResult: input.zeroResult ?? input.resultCount === 0,
					durationMs: input.durationMs ?? null,
					clickedPageId:
						input.clickedPageId && isValidUuid(input.clickedPageId)
							? input.clickedPageId
							: null,
					createdAt: new Date()
				})
				.returning();

			if (!created) throw new Error('Failed to record search analytics');
			await recordEvent({
				organizationId: tenant.orgId,
				workspaceId: wsUuid,
				workspaceSlug: input.workspaceId,
				type: 'search',
				actorKind: input.userId ? 'human' : 'system',
				actorId: input.userId ?? null,
				path: '',
				meta: {
					scope: input.scope ?? 'all',
					resultCount: input.resultCount,
					zeroResult: input.zeroResult ?? input.resultCount === 0,
					durationMs: input.durationMs ?? null
				}
			});
			return mapAnalyticsRow(created, input.workspaceId);
		})
	);
}

export async function listSearchAnalytics(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	options: { zeroResultOnly?: boolean; limit?: number } = {}
): Promise<SearchAnalyticsEntry[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const conditions = [eq(searchAnalytics.workspaceId, wsUuid)];
	if (options.zeroResultOnly) conditions.push(eq(searchAnalytics.zeroResult, true));
	const rows = await db
		.select()
		.from(searchAnalytics)
		.where(and(...conditions))
		.orderBy(desc(searchAnalytics.createdAt))
		.limit(Math.min(Math.max(options.limit ?? 20, 1), 200));
	return rows.map((row) => mapAnalyticsRow(row, workspaceId));
}
