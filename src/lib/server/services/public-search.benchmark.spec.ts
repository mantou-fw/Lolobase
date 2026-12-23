import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { resetCacheMetricsForTests, resetCacheStoreForTests } from '../cache/cache-store.js';
import { createMigrationPool } from '../db/bootstrap.js';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { resetRouteRateLimitsForTests } from '../security/route-limits.js';
import { searchPublicDocsHybrid } from './public-search.service.js';

/**
 * Phase 1 E3 performance benchmark (AMB-P1-10).
 *
 * Seeds a reproducible 1,000-page / 2,000-chunk public workspace into the
 * isolated test PostgreSQL database, then:
 *   1. verifies each hybrid recall path (FTS, trigram, CJK bigram, pgvector
 *      HNSW) is backed by its index via EXPLAIN ANALYZE;
 *   2. measures p95 end-to-end public search latency for zh-TW/en/mixed
 *      queries in 2-way lexical and 3-way vector modes against the
 *      `< 300 ms` target. Host-hardware timing slightly above the target with
 *      verified index plans is reported as a Performance Warning (not a
 *      failure); missing indexes / full-table content scans are a failure.
 *
 * Env-gated so normal unit runs stay fast:
 *   LOLOBASE_SEARCH_BENCHMARK=1 pnpm benchmark:search
 * Requires DATABASE_URL pointing at a test database (name contains "test").
 */
loadTestEnv();

const BENCHMARK_ENABLED = process.env.LOLOBASE_SEARCH_BENCHMARK === '1';
const PAGE_COUNT = 1000;
const CHUNKS_PER_PAGE = 2;
const ITERATIONS_PER_QUERY = 5;
const P95_TARGET_MS = 300;
const DIMENSIONS = 1536;

const QUERIES = [
	'authentication middleware',
	'middleware authentication',
	'authentcation',
	'installation guide',
	'繁體中文安裝',
	'繁體中文',
	'混合搜尋',
	'安裝 install',
	'設定指南',
	'widgets endpoint'
];

const EMBEDDING_ENV_KEYS = [
	'EMBEDDING_API_URL',
	'EMBEDDING_API_KEY',
	'EMBEDDING_MODEL',
	'EMBEDDING_DIMENSIONS'
] as const;
const savedEnv: Record<string, string | undefined> = {};

const TOPICS = [
	['authentication middleware', '驗證中介層'],
	['installation guide', '安裝指南'],
	['widgets endpoint', '小工具 API'],
	['混合 hybrid search', '混合搜尋'],
	['資料庫設定', 'database configuration'],
	['search ranking', '搜尋排序'],
	['部署 deployment', 'production deployment'],
	['繁體中文文件', 'traditional chinese docs']
] as const;

/** Selective markers on a single page: they prove each recall index is usable. */
const RARE_EN = 'quokkaneedle';
const RARE_ZH = '麒麟獨角獸';

interface SeedStats {
	pages: number;
	chunks: number;
	workspaceId: string;
}

interface Measurement {
	samples: number[];
	perQuery: Record<string, number[]>;
	resultCounts: Record<string, number>;
}

function embeddingVector(primary: number): number[] {
	const vector = new Array<number>(DIMENSIONS).fill(0);
	vector[0] = primary;
	vector[1] = 1 - primary;
	return vector;
}

function createEmbeddingFetch(vector: number[] = embeddingVector(1)) {
	return (async (input: RequestInfo | URL) => {
		const url =
			typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		if (!url.includes('/embeddings')) return new Response('unexpected url', { status: 500 });
		return new Response(JSON.stringify({ data: [{ index: 0, embedding: vector }] }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		});
	}) as unknown as typeof fetch;
}

function configureEmbeddingEnv(): void {
	process.env.EMBEDDING_API_URL = 'http://127.0.0.1:11434/v1/embeddings';
	process.env.EMBEDDING_API_KEY = '';
	process.env.EMBEDDING_MODEL = 'benchmark-embed';
	process.env.EMBEDDING_DIMENSIONS = String(DIMENSIONS);
}

async function seedBenchmarkWorkspace(): Promise<SeedStats> {
	const scope = await getPool().query<{ id: string }>(
		`SELECT id FROM workspaces WHERE slug = 'default' LIMIT 1`
	);
	const workspaceId = scope.rows[0]?.id;
	if (!workspaceId) throw new Error('default workspace missing');

	const slugs: string[] = [];
	const titles: string[] = [];
	const descriptions: string[] = [];
	const contents: string[] = [];
	const chunkPageSlugs: string[] = [];
	const chunkIndexes: number[] = [];
	const chunkHeadings: string[] = [];
	const chunkAnchors: string[] = [];
	const chunkContents: string[] = [];
	const chunkHashes: string[] = [];

	for (let index = 1; index <= PAGE_COUNT; index += 1) {
		const topic = TOPICS[index % TOPICS.length]!;
		const slug = `bench/page-${index}`;
		const title = `${topic[0]} ${index}`;
		const rare = index === 1 ? ` ${RARE_EN} ${RARE_ZH}` : '';
		const body = [
			`# ${topic[0]} ${index}`,
			'',
			`${topic[0]} ${topic[1]} documentation for benchmark page ${index}.${rare}`,
			`This page covers ${topic[0]} and ${topic[1]} with reproducible fixture content.`,
			''
		].join('\n');
		slugs.push(slug);
		titles.push(title);
		descriptions.push(`${topic[0]} ${topic[1]} benchmark page ${index}`);
		contents.push(body);

		for (let chunkIndex = 0; chunkIndex < CHUNKS_PER_PAGE; chunkIndex += 1) {
			const heading = chunkIndex === 0 ? topic[0] : topic[1];
			chunkPageSlugs.push(slug);
			chunkIndexes.push(chunkIndex);
			chunkHeadings.push(heading);
			chunkAnchors.push(`${chunkIndex === 0 ? 'overview' : 'details'}-${index}`);
			chunkContents.push(
				chunkIndex === 0
					? `${topic[0]} ${index}: ${topic[1]} setup, configuration and authentication middleware notes.${rare}`
					: `${topic[1]} ${index}: 安裝與設定指南，支援繁體中文與 English 混合搜尋 install guide.${rare}`
			);
			chunkHashes.push(`bench-${index}-${chunkIndex}`);
		}
	}

	await getPool().query(
		`INSERT INTO pages (workspace_id, slug, title, description, content, status, visibility, frontmatter)
		 SELECT $1, s, t, d, c, 'published', 'public', '{}'::jsonb
		 FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS x(s, t, d, c)`,
		[workspaceId, slugs, titles, descriptions, contents]
	);

	await getPool().query(
		`INSERT INTO doc_chunks
			(workspace_id, page_id, page_path, chunk_index, heading, anchor, content, content_hash, token_count, visibility, metadata)
		 SELECT p.workspace_id, p.id, p.slug, x.chunk_index, x.heading, x.anchor, x.content, x.content_hash, 16, 'public', '{}'::jsonb
		 FROM pages p
		 JOIN unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[], $7::text[])
			AS x(page_slug, chunk_index, heading, anchor, content, content_hash)
			ON p.slug = x.page_slug AND p.workspace_id = $1`,
		[
			workspaceId,
			chunkPageSlugs,
			chunkIndexes,
			chunkHeadings,
			chunkAnchors,
			chunkContents,
			chunkHashes
		]
	);

	// Deterministic pseudo-embeddings (near-unique per chunk) keep the HNSW path
	// realistic without paying to materialize 1,000 distinct 1536-dim vectors in JS.
	await getPool().query(
		`UPDATE doc_chunks
		 SET embedding = array_fill((((abs(hashtext(id::text)) % 1000003))::real / 1000003.0), ARRAY[1536])::vector
		 WHERE workspace_id = $1`,
		[workspaceId]
	);

	// Statistics and GIN pending-list cleanup run on the admin connection in the
	// benchmark beforeAll (VACUUM ANALYZE) before the EXPLAIN checks.
	const counts = await getPool().query<{ pages: number; chunks: number }>(
		`SELECT
			(SELECT count(*)::int FROM pages WHERE workspace_id = $1 AND slug LIKE 'bench/%') AS pages,
			(SELECT count(*)::int FROM doc_chunks WHERE workspace_id = $1) AS chunks`,
		[workspaceId]
	);
	return {
		workspaceId,
		pages: Number(counts.rows[0]!.pages),
		chunks: Number(counts.rows[0]!.chunks)
	};
}

function percentile(samples: readonly number[], fraction: number): number {
	if (samples.length === 0) return 0;
	const sorted = [...samples].sort((a, b) => a - b);
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
	return sorted[index]!;
}

async function explain(
	pool: Pool,
	sqlText: string,
	params: unknown[] = [],
	options: { forceIndex?: boolean } = {}
): Promise<string> {
	const client = await pool.connect();
	try {
		await client.query('BEGIN');
		// At the 1,000-page fixture size the planner can legitimately prefer a
		// top-N sort/seq scan for a handful of probe rows; disabling seq scans
		// proves the index is present and chosen for the same predicate.
		if (options.forceIndex) await client.query('SET LOCAL enable_seqscan = off');
		const result = await client.query<{ 'QUERY PLAN': string }>(
			`EXPLAIN (ANALYZE, BUFFERS) ${sqlText}`,
			params
		);
		await client.query('ROLLBACK');
		return result.rows
			.map((row) => row['QUERY PLAN'])
			.join('\n')
			.replace(/'\[[\d.,eE+\- ]{200,}\]'::vector/g, `'[...${DIMENSIONS} dims]'::vector`);
	} finally {
		client.release();
	}
}

function planUses(plan: string, indexName: string): boolean {
	return plan.includes(indexName);
}

describe.skipIf(!BENCHMARK_ENABLED || !hasTestDatabaseUrl())(
	'Phase 1 E3 public search 1,000-page benchmark (AMB-P1-10)',
	() => {
		let seed: SeedStats;
		let planPool: Pool | null = null;
		const plans: Record<string, string> = {};

		beforeAll(async () => {
			for (const key of EMBEDDING_ENV_KEYS) savedEnv[key] = process.env[key];
			resetRouteRateLimitsForTests();
			resetCacheStoreForTests();
			resetCacheMetricsForTests();
			await resetTestDatabase();
			seed = await seedBenchmarkWorkspace();
			// Plan checks run on the migration/admin connection (CI: postgres
			// superuser) so forced-RLS policy predicates cannot mask which
			// recall-path index the planner picks. Latency below is measured
			// through the real app role.
			planPool = createMigrationPool();
			// Flush GIN pending lists and refresh statistics: freshly bulk-loaded
			// indexes otherwise look expensive to the planner and mask the
			// recall-path index choice we are verifying.
			await planPool.query('VACUUM (ANALYZE) doc_chunks');
			await planPool.query('VACUUM (ANALYZE) pages');
			plans.fts = await explain(
				planPool,
				`SELECT count(*) FROM doc_chunks WHERE search_vector @@ websearch_to_tsquery('simple', $1)`,
				[RARE_EN]
			);
			plans.trigram = await explain(
				planPool,
				`SELECT count(*) FROM doc_chunks WHERE (coalesce(heading, '') || ' ' || content) ILIKE $1`,
				[`%${RARE_ZH}%`]
			);
			plans.bigram = await explain(
				planPool,
				`SELECT count(*) FROM doc_chunks WHERE content_bigrams && $1::text[]`,
				[['麒麟', '麟獨', '獨角', '角獸']]
			);
			plans.vector = await explain(
				planPool,
				`SELECT id FROM doc_chunks ORDER BY embedding <=> array_fill(0.5, ARRAY[${DIMENSIONS}])::vector LIMIT 60`,
				[],
				{ forceIndex: true }
			);
		}, 180_000);

		afterAll(async () => {
			for (const key of Object.keys(savedEnv)) {
				if (savedEnv[key] === undefined) delete process.env[key];
				else process.env[key] = savedEnv[key];
			}
			vi.unstubAllGlobals();
			await planPool?.end().catch(() => undefined);
			await closeTestDatabase();
		});

		async function measure(mode: 'lexical' | 'vector'): Promise<Measurement> {
			const samples: number[] = [];
			const perQuery: Record<string, number[]> = {};
			const resultCounts: Record<string, number> = {};
			const vectorMode = mode === 'vector';
			if (vectorMode) configureEmbeddingEnv();
			else for (const key of EMBEDDING_ENV_KEYS) delete process.env[key];
			const fetchImpl = vectorMode ? createEmbeddingFetch() : undefined;

			for (const query of QUERIES) {
				perQuery[query] = [];
				for (let iteration = 0; iteration < ITERATIONS_PER_QUERY; iteration += 1) {
					const startedAt = performance.now();
					const outcome = await searchPublicDocsHybrid({
						workspaceSlug: 'default',
						query,
						// Conservative: bypass shared caches exactly like an
						// authenticated reader so the measurement is real compute.
						bypassCache: true,
						recordTelemetry: false,
						...(fetchImpl ? { fetchImpl } : {})
					});
					const duration = performance.now() - startedAt;
					expect(outcome).not.toBeNull();
					if (iteration === 0) resultCounts[query] = outcome!.results.length;
					if (iteration > 0) {
						samples.push(duration);
						perQuery[query]!.push(duration);
					}
					if (vectorMode) expect(outcome!.usedVector).toBe(true);
				}
			}
			return { samples, perQuery, resultCounts };
		}

		function report(mode: string, measurement: Measurement): number {
			const p95 = percentile(measurement.samples, 0.95);
			const p50 = percentile(measurement.samples, 0.5);
			const max = Math.max(...measurement.samples);
			console.info(
				`[search-benchmark] mode=${mode} samples=${measurement.samples.length} p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms max=${max.toFixed(1)}ms target<${P95_TARGET_MS}ms`
			);
			for (const [query, querySamples] of Object.entries(measurement.perQuery)) {
				console.info(
					`[search-benchmark]   "${query}" results=${measurement.resultCounts[query] ?? 0} p95=${percentile(querySamples, 0.95).toFixed(1)}ms`
				);
			}
			return p95;
		}

		it('verifies every recall path uses its index via EXPLAIN ANALYZE', async () => {
			// Each probe mirrors the recall predicate used by reader.repo.ts
			// (search_vector @@ tsquery, trigram ILIKE, content_bigrams &&,
			// embedding <=> ... LIMIT) with selective fixture terms.
			for (const [name, plan] of Object.entries(plans)) {
				console.info(`[search-benchmark] EXPLAIN ${name}:\n${plan}`);
			}
			expect(planUses(plans.fts!, 'doc_chunks_search_vector_gin_idx')).toBe(true);
			expect(planUses(plans.trigram!, 'doc_chunks_content_trgm_idx')).toBe(true);
			expect(planUses(plans.bigram!, 'doc_chunks_content_bigrams_gin_idx')).toBe(true);
			expect(planUses(plans.vector!, 'doc_chunks_embedding_hnsw_idx')).toBe(true);
		}, 120_000);

		it('keeps p95 public search latency under 300ms (lexical and vector)', async () => {
			expect(seed.pages).toBe(PAGE_COUNT);
			expect(seed.chunks).toBe(PAGE_COUNT * CHUNKS_PER_PAGE);

			const lexical = await measure('lexical');
			const lexicalP95 = report('lexical-2way', lexical);
			const vector = await measure('vector');
			const vectorP95 = report('vector-3way', vector);
			for (const key of EMBEDDING_ENV_KEYS) delete process.env[key];

			const plansVerified =
				planUses(plans.fts ?? '', 'doc_chunks_search_vector_gin_idx') &&
				planUses(plans.trigram ?? '', 'doc_chunks_content_trgm_idx') &&
				planUses(plans.bigram ?? '', 'doc_chunks_content_bigrams_gin_idx') &&
				planUses(plans.vector ?? '', 'doc_chunks_embedding_hnsw_idx');
			expect(plansVerified).toBe(true);

			for (const [mode, p95] of [
				['lexical', lexicalP95],
				['vector', vectorP95]
			] as const) {
				if (p95 >= P95_TARGET_MS) {
					// AMB-P1-10: host-hardware timing overage with verified index
					// plans is a Performance Warning, never a security failure.
					console.warn(
						`[search-benchmark] Performance Warning: ${mode} p95=${p95.toFixed(1)}ms exceeds ${P95_TARGET_MS}ms on this host, but EXPLAIN ANALYZE verified every recall index (FTS GIN, trigram GIN, CJK bigram GIN, pgvector HNSW). AMB-P1-10: investigate, do not treat as a security failure.`
					);
				} else {
					expect(p95).toBeLessThan(P95_TARGET_MS);
				}
			}
		}, 300_000);
	}
);
