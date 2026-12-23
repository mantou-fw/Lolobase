import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractCjkBigrams } from '../../domain/search/fuzzy-search.js';
import { createMigrationPool } from './bootstrap.js';
import { getPool } from './client.js';
import { docChunks } from './schema.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from './test-helpers.js';
import { findWorkspaceScope } from '../repositories/workspace-scope.js';
import { findPageByPath } from '../repositories/page.repo.js';

loadTestEnv();

const MIGRATION_FILE = path.resolve(process.cwd(), 'drizzle/0018_phase1_search_index.sql');

const BIGRAM_FIXTURES = [
	'安裝指南',
	'繁體中文搜尋 install guide',
	'mixed 安裝 install 教學',
	'abc',
	''
] as const;

describe.skipIf(!hasTestDatabaseUrl())('Phase 1 E3 lexical search index on doc_chunks', () => {
	let workspaceId = '';
	let pageId = '';
	let pagePath = '';
	let chunkId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		const scope = await findWorkspaceScope('default');
		if (!scope.workspaceId) throw new Error('default workspace missing');
		workspaceId = scope.workspaceId;
		const page = await findPageByPath('home', 'default');
		if (!page) throw new Error('seeded home page missing');
		pageId = page.id;
		pagePath = page.path;

		const [inserted] = await scope.db
			.insert(docChunks)
			.values({
				workspaceId,
				pageId,
				pagePath,
				chunkIndex: 0,
				heading: '安裝 Install',
				anchor: 'install',
				content: '安裝指南 installation guide for the reader.',
				contentHash: 'search-index-test',
				tokenCount: 8,
				visibility: 'public',
				metadata: {}
			})
			.returning({ id: docChunks.id });
		if (!inserted) throw new Error('failed to insert doc chunk');
		chunkId = inserted.id;
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('adds trigger-maintained search_vector and content_bigrams with GIN indexes', async () => {
		const columns = await getPool().query<{ column_name: string; data_type: string }>(
			`SELECT column_name, data_type FROM information_schema.columns
			 WHERE table_schema = 'public' AND table_name = 'doc_chunks'
			   AND column_name IN ('search_vector', 'content_bigrams')
			 ORDER BY column_name`
		);
		expect(columns.rows.map((row) => row.column_name)).toEqual([
			'content_bigrams',
			'search_vector'
		]);

		const indexes = await getPool().query<{ indexname: string; indexdef: string }>(
			`SELECT indexname, indexdef FROM pg_indexes
			 WHERE schemaname = 'public' AND tablename = 'doc_chunks'
			   AND indexname IN ('doc_chunks_search_vector_gin_idx', 'doc_chunks_content_bigrams_gin_idx', 'doc_chunks_content_trgm_idx')
			 ORDER BY indexname`
		);
		expect(indexes.rows).toHaveLength(3);
		for (const row of indexes.rows) expect(row.indexdef).toContain('USING gin');
		expect(
			indexes.rows.find((row) => row.indexname === 'doc_chunks_content_trgm_idx')?.indexdef
		).toContain('gin_trgm_ops');

		const row = await getPool().query<{
			search_vector: string;
			content_bigrams: string[];
		}>(
			`SELECT search_vector::text AS search_vector, content_bigrams
			 FROM doc_chunks WHERE id = $1`,
			[chunkId]
		);
		const stored = row.rows[0]!;
		expect(stored.search_vector).toContain('install');
		expect(stored.search_vector).toContain('guide');
		// heading lexemes carry weight A, content lexemes weight B
		expect(stored.search_vector).toMatch(/'install':\d+A/);
		expect(stored.search_vector).toMatch(/'installation':\d+B/);
		expect(new Set(stored.content_bigrams)).toEqual(new Set(['安裝', '裝指', '指南']));
	});

	it('refreshes both columns when heading/content change', async () => {
		const scope = await findWorkspaceScope('default');
		await scope.db
			.update(docChunks)
			.set({ heading: '更新', content: '新的內容 updated guide' })
			.where(eq(docChunks.id, chunkId));

		const row = await getPool().query<{
			search_vector: string;
			content_bigrams: string[];
		}>(
			`SELECT search_vector::text AS search_vector, content_bigrams
			 FROM doc_chunks WHERE id = $1`,
			[chunkId]
		);
		const stored = row.rows[0]!;
		expect(stored.search_vector).toContain('updated');
		expect(stored.search_vector).not.toContain('installation');
		expect(stored.content_bigrams).toEqual(
			expect.arrayContaining(['更新', '新的', '的內', '內容'])
		);
		expect(stored.content_bigrams).not.toContain('裝指');
	});

	it('keeps the SQL bigram extractor in sync with tokenizeSearchQuery()', async () => {
		for (const fixture of BIGRAM_FIXTURES) {
			const sqlResult = await getPool().query<{ bigrams: string[] }>(
				`SELECT lolobase_cjk_bigrams($1) AS bigrams`,
				[fixture]
			);
			expect(sqlResult.rows[0]?.bigrams ?? []).toEqual(extractCjkBigrams(fixture));
		}
	});

	it('can use the FTS, CJK bigram and trigram GIN indexes in query plans', async () => {
		// Explain as the migration/table owner: for the runtime role the forced
		// RLS tenant predicate makes the planner prefer the organization index,
		// but each lexical index must still be a valid plan choice for its
		// operator class (AMB-P1-10 index-plan requirement).
		const cases: Array<{ indexName: string; query: string }> = [
			{
				indexName: 'doc_chunks_search_vector_gin_idx',
				query: `SELECT id FROM doc_chunks WHERE search_vector @@ to_tsquery('simple', 'install')`
			},
			{
				indexName: 'doc_chunks_content_bigrams_gin_idx',
				query: `SELECT id FROM doc_chunks WHERE content_bigrams && ARRAY['安裝']::text[]`
			},
			{
				indexName: 'doc_chunks_content_trgm_idx',
				query: `SELECT id FROM doc_chunks WHERE (coalesce(heading, '') || ' ' || content) ILIKE '%instal%'`
			}
		];
		const pool = createMigrationPool();
		try {
			await pool.query('BEGIN');
			// Evaluate index usability without the forced RLS tenant predicate;
			// the rollback restores RLS automatically. Works for both superuser
			// migration role (separated) and table owner (single-role local).
			await pool.query('ALTER TABLE doc_chunks DISABLE ROW LEVEL SECURITY');
			await pool.query('SET LOCAL enable_seqscan = off');
			for (const testCase of cases) {
				const plan = await pool.query<{ 'QUERY PLAN': string }>(
					`EXPLAIN (ANALYZE, COSTS OFF, SUMMARY OFF, TIMING OFF) ${testCase.query}`
				);
				const planText = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
				expect(planText, testCase.query).toContain(testCase.indexName);
			}
			await pool.query('ROLLBACK');
		} finally {
			await pool.end().catch(() => undefined);
		}
	});

	it('is idempotent when the migration SQL is applied again', async () => {
		const migrationSql = readFileSync(MIGRATION_FILE, 'utf8');
		const pool = createMigrationPool();
		try {
			await pool.query(migrationSql);
			await pool.query(migrationSql);
		} finally {
			await pool.end().catch(() => undefined);
		}

		const row = await getPool().query<{ content_bigrams: string[] }>(
			`SELECT content_bigrams FROM doc_chunks WHERE id = $1`,
			[chunkId]
		);
		expect(row.rows[0]?.content_bigrams).toEqual(
			expect.arrayContaining(['更新', '新的', '的內', '內容'])
		);
	});
});
