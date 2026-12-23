import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapDb, createMigrationPool, resetBootstrapState } from './bootstrap.js';
import { closeTestDatabase, hasTestDatabaseUrl, loadTestEnv, resetTestDatabase } from './test-helpers.js';
import { getPool, withTx } from './client.js';
import { seedDatabase } from './seed-data.js';
import { pages } from './schema.js';

loadTestEnv();

const REQUIRED_TABLES = [
	'account',
	'invitation',
	'member',
	'organizations',
	'session',
	'verification',
	'workspaces',
	'users',
	'roles',
	'workspace_members',
	'sessions',
	'settings',
	'folders',
	'pages',
	'page_versions',
	'page_links',
	'tags',
	'page_tags',
	'comments',
	'approvals',
	'assets',
	'drawings',
	'notes',
	'kanban_boards',
	'kanban_columns',
	'kanban_tasks',
	'mcp_tokens',
	'doc_chunks',
	'search_analytics',
	'docs_events',
	'events',
	'reader_escalations',
	'github_sync_state',
	'github_sync_commits',
	'github_webhook_deliveries'
];

describe.skipIf(!hasTestDatabaseUrl())('Phase 1 live PostgreSQL verification', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('creates all 35 tables, required indexes, extensions, and generated search vectors', async () => {
		const catalogPool = createMigrationPool();
		try {
			const tableRows = await catalogPool.query<{ table_name: string }>(
				`SELECT table_name FROM information_schema.tables
				 WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
				 ORDER BY table_name`
			);
			const tableNames = tableRows.rows.map((row) => row.table_name);
			expect(tableNames.length).toBe(35);
			expect(tableNames.slice().sort()).toEqual([...REQUIRED_TABLES].sort());
		} finally {
			await catalogPool.end().catch(() => undefined);
		}

		const indexRows = await getPool().query<{ indexname: string; indexdef: string }>(
			`SELECT indexname, indexdef FROM pg_indexes
			 WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
			[
				[
					'pages_workspace_slug_unique',
					'pages_search_vector_gin_idx',
					'pages_title_trgm_gin_idx',
					'pages_slug_trgm_gin_idx',
					'page_links_source_target_idx',
					'doc_chunks_embedding_hnsw_idx',
					'notes_workspace_daily_date_unique',
					'kanban_tasks_column_position_unique'
				]
			]
		);
		const indexMap = new Map(indexRows.rows.map((row) => [row.indexname, row.indexdef]));
		expect(indexMap.get('pages_workspace_slug_unique')).toMatch(
			/UNIQUE INDEX.*\(workspace_id, slug\)/
		);
		expect(indexMap.get('pages_search_vector_gin_idx')).toMatch(/USING gin \(search_vector\)/);
		expect(indexMap.get('pages_title_trgm_gin_idx')).toMatch(/USING gin \(title gin_trgm_ops\)/);
		expect(indexMap.get('pages_slug_trgm_gin_idx')).toMatch(/USING gin \(slug gin_trgm_ops\)/);
		expect(indexMap.get('page_links_source_target_idx')).toMatch(
			/UNIQUE INDEX.*\(source_page_id, target_page_id\)/
		);
		expect(indexMap.get('doc_chunks_embedding_hnsw_idx')).toMatch(
			/USING hnsw \(embedding vector_cosine_ops\)/
		);
		expect(indexMap.get('notes_workspace_daily_date_unique')).toMatch(
			/UNIQUE INDEX.*\(workspace_id, daily_date\)/
		);
		expect(indexMap.get('kanban_tasks_column_position_unique')).toMatch(
			/UNIQUE INDEX.*\(column_id, "?position"?\)/
		);

		const extensions = await getPool().query<{ extname: string }>(
			`SELECT extname FROM pg_extension
			 WHERE extname = ANY($1::text[]) ORDER BY extname`,
			[['pgcrypto', 'pg_trgm', 'vector']]
		);
		expect(extensions.rows.map((row) => row.extname).sort()).toEqual([
			'pg_trgm',
			'pgcrypto',
			'vector'
		]);

		const searchVectorRow = await getPool().query<{ sv: string }>(
			`SELECT search_vector::text AS sv FROM pages WHERE slug = 'home'`
		);
		expect(searchVectorRow.rows[0]?.sv).toBeTruthy();
	});

	it('re-runs bootstrap and seed idempotently with no duplicates', async () => {
		const counts = async () => {
			const result = await getPool().query<{
				pages: number;
				versions: number;
				roles: number;
				links: number;
				tags: number;
				page_tags: number;
				workspaces: number;
				settings: number;
			}>(
				`SELECT
					(SELECT count(*)::int FROM pages) AS pages,
					(SELECT count(*)::int FROM page_versions) AS versions,
					(SELECT count(*)::int FROM roles) AS roles,
					(SELECT count(*)::int FROM page_links) AS links,
					(SELECT count(*)::int FROM tags) AS tags,
					(SELECT count(*)::int FROM page_tags) AS page_tags,
					(SELECT count(*)::int FROM workspaces) AS workspaces,
					(SELECT count(*)::int FROM settings) AS settings`
			);
			return result.rows[0];
		};

		const before = await counts();
		expect(before).toEqual({
			pages: 5,
			versions: 5,
			roles: 4,
			links: 11,
			tags: 8,
			page_tags: 11,
			workspaces: 1,
			settings: 1
		});

		resetBootstrapState();
		const rerun = await bootstrapDb();
		expect(rerun.extensions).toEqual(['pgcrypto', 'pg_trgm', 'vector']);
		expect(rerun.seed).toEqual(
			expect.objectContaining({
				workspaceCreated: false,
				pagesInserted: 0,
				versionsInserted: 0,
				pageTagsInserted: 0,
				linksInserted: 0
			})
		);
		expect(await counts()).toEqual(before);

		const seedAgain1 = await seedDatabase();
		const seedAgain2 = await seedDatabase();
		for (const summary of [seedAgain1, seedAgain2]) {
			expect(summary.workspaceCreated).toBe(false);
			expect(summary.pagesInserted).toBe(0);
			expect(summary.versionsInserted).toBe(0);
			expect(summary.pageTagsInserted).toBe(0);
			expect(summary.linksInserted).toBe(0);
		}
		expect(await counts()).toEqual(before);
	});

	it('rolls back withTx on thrown errors and leaves no partial rows', async () => {
		const ws = await getPool().query<{ id: string }>(
			`SELECT id FROM workspaces WHERE slug = 'default'`
		);
		const workspaceId = ws.rows[0]?.id;
		expect(workspaceId).toBeTruthy();

		await expect(
			withTx(async (tx) => {
				await tx.insert(pages).values({
					workspaceId: workspaceId!,
					slug: 'rollback/phase1-check',
					title: 'Rollback Phase 1 Check'
				});
				throw new Error('forced rollback');
			})
		).rejects.toThrow('forced rollback');

		const lingering = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM pages WHERE slug = 'rollback/phase1-check'`
		);
		expect(lingering.rows[0]?.count).toBe(0);
	});
});
