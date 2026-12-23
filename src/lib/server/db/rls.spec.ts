import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, withTx } from './client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from './test-helpers.js';
import { docChunks, pages, workspaces } from './schema.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import { runWithTenantContext } from './tenant-context.js';

loadTestEnv();

const ORG_B_ID = '00000000-0000-4000-8000-0000000000b2';
const TENANT_TABLES = [
	'workspaces', 'settings', 'folders', 'pages', 'page_versions',
	'page_links', 'tags', 'page_tags', 'comments', 'approvals', 'assets',
	'drawings', 'notes', 'kanban_boards', 'kanban_columns', 'kanban_tasks',
	'mcp_tokens', 'doc_chunks', 'reader_escalations', 'docs_events',
	'search_analytics', 'sessions', 'workspace_members', 'roles'
];

async function expectRlsViolation(promise: Promise<unknown>): Promise<void> {
	try {
		await promise;
		throw new Error('Expected RLS violation');
	} catch (error) {
		const candidate = error as { message?: string; cause?: { message?: string; code?: string } };
		const combined = `${candidate.message ?? ''} ${candidate.cause?.message ?? ''}`;
		expect(candidate.cause?.code ?? '').not.toBe('Expected RLS violation');
		expect(combined).toMatch(/row-level security|42501/i);
	}
}

describe.skipIf(!hasTestDatabaseUrl())('E16.4 PostgreSQL RLS isolation', () => {
	let orgBWorkspaceId = '';
	let orgBPageId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		await getPool().query(
			`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Org B', 'org-b')`,
			[ORG_B_ID]
		);
		const result = await runWithTenantContext({ orgId: ORG_B_ID, source: 'host' }, () =>
			withTx(async (tx) => {
				const [workspace] = await tx
					.insert(workspaces)
					.values({
						organizationId: ORG_B_ID,
						slug: 'default',
						name: 'Org B Default Workspace'
					})
					.returning({ id: workspaces.id });
				const [page] = await tx
					.insert(pages)
					.values({
						workspaceId: workspace!.id,
						slug: 'org-b-secret',
						title: 'Org B Secret',
						content: 'ORG_B_SECRET_CONTENT'
					})
					.returning({ id: pages.id });
				return { workspaceId: workspace!.id, pageId: page!.id };
			})
		);
		orgBWorkspaceId = result.workspaceId;
		orgBPageId = result.pageId;
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('uses a non-superuser, non-BYPASSRLS app role and forces RLS with policies on every tenant table', async () => {
		const role = await getPool().query<{ rolsuper: boolean; rolbypassrls: boolean }>(
			`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`
		);
		expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });

		for (const table of TENANT_TABLES) {
			const flags = await getPool().query<{
				relrowsecurity: boolean;
				relforcerowsecurity: boolean;
				policy_count: number;
				using_expr: string;
				check_expr: string;
			}>(
				`SELECT c.relrowsecurity, c.relforcerowsecurity,
				        (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policy_count,
				        coalesce((SELECT string_agg(pg_get_expr(p.polqual, p.polrelid), ' | ') FROM pg_policy p WHERE p.polrelid = c.oid AND (p.polname = 'tenant_isolation' OR $1 = 'roles')), '') AS using_expr,
				        coalesce((SELECT string_agg(pg_get_expr(p.polwithcheck, p.polrelid), ' | ') FROM pg_policy p WHERE p.polrelid = c.oid AND (p.polname = 'tenant_isolation' OR $1 = 'roles')), '') AS check_expr
				 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
				 WHERE n.nspname = 'public' AND c.relname = $1`,
				[table]
			);
			const row = flags.rows[0];
			expect(row, table).toBeTruthy();
			expect(row!.relrowsecurity, `${table} enable RLS`).toBe(true);
			expect(row!.relforcerowsecurity, `${table} force RLS`).toBe(true);
			expect(row!.policy_count, `${table} policy`).toBeGreaterThanOrEqual(1);
			expect(row!.using_expr, `${table} USING`).toContain(`current_setting('app.org_id'::text, true)`);
			expect(row!.check_expr, `${table} WITH CHECK`).toContain(`current_setting('app.org_id'::text, true)`);
		}
	});

	it('isolates rows across organizations even when queries omit WHERE organization_id', async () => {
		// Default pool session is scoped to the default organization.
		const defaultPages = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM pages`
		);
		expect(
			(await getPool().query<{ count: number }>(
				`SELECT count(*)::int AS count FROM pages WHERE workspace_id = $1`,
				[orgBWorkspaceId]
			)).rows[0]?.count
		).toBe(0);
		expect((await getPool().query(`SELECT id FROM pages WHERE id = $1`, [orgBPageId])).rows).toHaveLength(0);
		expect(
			(await getPool().query(
				`SELECT count(*)::int AS count FROM workspaces WHERE slug = 'default'`
			)).rows[0] as { count: number }
		).toMatchObject({ count: 1 });

		// Under Org B tenant context, only Org B data is visible.
		const orgB = await runWithTenantContext({ orgId: ORG_B_ID, source: 'host' }, () =>
			withTx(async (tx) => {
				const visibleOrganizations = await tx.execute(
					sql`SELECT DISTINCT organization_id::text AS organization_id FROM pages`
				);
				const pageRows = await tx.execute(
					sql`SELECT slug FROM pages WHERE workspace_id = ${orgBWorkspaceId}`
				);
				const defaultWorkspaceRows = await tx.execute(
					sql`SELECT id, organization_id::text AS organization_id FROM workspaces WHERE slug = 'default'`
				);
				return {
					orgs: (visibleOrganizations.rows as unknown as Array<{ organization_id: string }>).map(
						(row) => row.organization_id
					),
					slugs: (pageRows.rows as unknown as Array<{ slug: string }>).map((row) => row.slug),
					workspaces: defaultWorkspaceRows.rows as unknown as Array<{
						id: string;
						organization_id: string;
					}>
				};
			})
		);
		expect(orgB.orgs).toEqual([ORG_B_ID]);
		expect(orgB.slugs).toEqual(['org-b-secret']);
		expect(orgB.workspaces).toHaveLength(1);
		expect(orgB.workspaces[0]?.id).toBe(orgBWorkspaceId);
		expect(orgB.workspaces[0]?.organization_id).toBe(ORG_B_ID);

		// Org A default context cannot see Org B data even via unqualified query.
		const orgA = await runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
			withTx(async (tx) => {
				const rows = await tx.execute(
					sql`SELECT count(*)::int AS count FROM pages WHERE workspace_id = ${orgBWorkspaceId}`
				);
				return (rows.rows as unknown as Array<{ count: number }>)[0]?.count;
			})
		);
		expect(orgA).toBe(0);
		expect(defaultPages.rows[0]?.count).toBeGreaterThan(0);
	});

	it('rejects cross-tenant inserts/updates via WITH CHECK policies', async () => {
		await expectRlsViolation(
			runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
				withTx(async (tx) => {
					await tx.insert(workspaces).values({
						organizationId: ORG_B_ID,
						slug: 'cross-tenant-workspace',
						name: 'Cross Tenant'
					});
				})
			)
		);

		await expectRlsViolation(
			runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
				withTx(async (tx) => {
					await tx.insert(pages).values({
						workspaceId: orgBWorkspaceId,
						slug: 'cross-tenant-page',
						title: 'Cross Tenant Page'
					});
				})
			)
		);

		await expect(
			runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
				withTx(async (tx) => {
					await tx.execute(
						sql`UPDATE pages SET title = 'hacked' WHERE workspace_id = ${orgBWorkspaceId}`
					);
				})
			)
		).resolves.toBeUndefined();

		const title = await runWithTenantContext({ orgId: ORG_B_ID }, () =>
			withTx(async (tx) => {
				const rows = await tx.execute(
					sql`SELECT title FROM pages WHERE id = ${orgBPageId}`
				);
				return (rows.rows as unknown as Array<{ title: string }>)[0]?.title;
			})
		);
		expect(title).toBe('Org B Secret');
	});

	it('enables pgvector iterative scan so tenant filters do not under-return HNSW results', async () => {
		const setting = await getPool().query<{ iterative: string }>(
			`SELECT current_setting('hnsw.iterative_scan', true) AS iterative`
		);
		expect(setting.rows[0]?.iterative).toBe('relaxed_order');

		const vectorB = new Array<number>(1536).fill(0.01);
		vectorB[0] = 1;
		const vectorA = new Array<number>(1536).fill(0.01);
		vectorA[0] = 0.5;
		const vectorBLiteral = `[${vectorB.join(',')}]`;
		const orgAPage = await runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
			withTx(async (tx) => {
				const [ws] = await tx
					.select({ id: workspaces.id })
					.from(workspaces)
					.where(sql`${workspaces.slug} = 'default'`)
					.limit(1);
				const [page] = await tx
					.insert(pages)
					.values({
						workspaceId: ws!.id,
						slug: 'org-a-vector-page',
						title: 'Org A Vector Page',
						content: 'A'
					})
					.returning({ id: pages.id });
				return { workspaceId: ws!.id, pageId: page!.id };
			})
		);

		// 120 Org B chunks are closer to the query vector and sit against the HNSW index.
		await runWithTenantContext({ orgId: ORG_B_ID }, () =>
			withTx(async (tx) => {
				for (let index = 0; index < 120; index += 1) {
					await tx.insert(docChunks).values({
						workspaceId: orgBWorkspaceId,
						pageId: orgBPageId,
						pagePath: 'org-b-secret',
						chunkIndex: index,
						heading: 'B',
						anchor: 'b',
						content: `B chunk ${index}`,
						contentHash: `b-${index}`,
						tokenCount: 2,
						embedding: vectorB,
						visibility: 'public',
						metadata: {}
					});
				}
			})
		);
		await runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
			withTx(async (tx) => {
				await tx.insert(docChunks).values({
					workspaceId: orgAPage.workspaceId,
					pageId: orgAPage.pageId,
					pagePath: 'org-a-vector-page',
					chunkIndex: 0,
					heading: 'A',
					anchor: 'a',
					content: 'A chunk',
					contentHash: 'a-0',
					tokenCount: 2,
					embedding: vectorA,
					visibility: 'public',
					metadata: {}
				});
			})
		);

		const found = await runWithTenantContext({ orgId: DEFAULT_ORGANIZATION_ID }, () =>
			withTx(async (tx) => {
				await tx.execute(sql`SET LOCAL enable_seqscan = off`);
				const rows = await tx.execute(
					sql`SELECT page_path FROM doc_chunks
					    WHERE embedding IS NOT NULL
					    ORDER BY embedding <=> ${vectorBLiteral}::vector
					    LIMIT 1`
				);
				return rows.rows as unknown as Array<{ page_path: string }>;
			})
		);
		expect(found).toHaveLength(1);
		expect(found[0]?.page_path).toBe('org-a-vector-page');
	});
});
