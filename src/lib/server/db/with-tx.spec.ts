import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb as getBootstrappedDb } from './bootstrap.js';
import { db, getPool, withTx } from './client.js';
import { workspaces } from './schema.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from './test-helpers.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import { runWithTenantContext } from './tenant-context.js';
import { findWorkspaceScope, openWorkspaceScope } from '../repositories/workspace-scope.js';

loadTestEnv();

interface AffinityRow {
	pid: number;
	org: string;
}

async function readAffinity(
	executor: Pick<typeof db, 'execute'>
): Promise<AffinityRow> {
	const result = await executor.execute(
		sql`SELECT pg_backend_pid()::int AS pid, current_setting('app.org_id', true) AS org`
	);
	return (result.rows as unknown as AffinityRow[])[0]!;
}

describe.skipIf(!hasTestDatabaseUrl())('withTx AsyncLocalStorage connection affinity', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('binds db proxy, bootstrap.getDb() and workspace scopes to the active transaction connection', async () => {
		const outsidePid = (await getPool().query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
			.rows[0]!.pid;

		await withTx(async (tx) => {
			await tx.execute(sql`SELECT set_config('app.org_id', ${DEFAULT_ORGANIZATION_ID}, true)`);
			const txRow = await readAffinity(tx);
			expect(txRow.org).toBe(DEFAULT_ORGANIZATION_ID);

			// 1. db proxy (src/lib/server/db/client.ts)
			const proxyRow = await readAffinity(db);
			expect(proxyRow).toEqual(txRow);

			// 2. bootstrap.getDb() (src/lib/server/db/bootstrap.ts)
			const bootstrapped = await getBootstrappedDb();
			const bootstrapRow = await readAffinity(bootstrapped);
			expect(bootstrapRow).toEqual(txRow);

			// 3. openWorkspaceScope / findWorkspaceScope (workspace-scope.ts)
			const opened = await openWorkspaceScope('default');
			expect(opened.workspaceId).toBeTruthy();
			expect(await readAffinity(opened.db)).toEqual(txRow);

			const found = await findWorkspaceScope('default');
			expect(found.workspaceId).toBe(opened.workspaceId);
			expect(await readAffinity(found.db)).toEqual(txRow);

			const missing = await findWorkspaceScope('does-not-exist');
			expect(missing.workspaceId).toBeNull();
			expect(await readAffinity(missing.db)).toEqual(txRow);

			// A separate connection cannot observe transaction-local state.
			const other = await getPool().connect();
			try {
				const otherRow = await other.query<{ pid: number; org: string | null }>(
					`SELECT pg_backend_pid()::int AS pid, current_setting('app.org_id', true) AS org`
				);
				expect(otherRow.rows[0]!.pid).not.toBe(txRow.pid);
				expect(otherRow.rows[0]!.org).toBe(DEFAULT_ORGANIZATION_ID);
			} finally {
				other.release();
			}
		});
		expect(outsidePid).toBeGreaterThan(0);
	});

	it('keeps uncommitted writes visible across all three executors and rolls back on error', async () => {
		const slug = 'tx-affinity-rollback';

		await expect(
			withTx(async (tx) => {
				expect(await readAffinity(tx)).toBeTruthy();
				await db.insert(workspaces).values({
					organizationId: DEFAULT_ORGANIZATION_ID,
					slug,
					name: 'Rollback Workspace',
					description: '',
					icon: '🧪',
					homePath: 'home',
					showDraftsInSidebar: true,
					isDefault: false
				});

				const viaBootstrap = await getBootstrappedDb();
				const busy = await viaBootstrap
					.select({ id: workspaces.id })
					.from(workspaces)
					.where(eq(workspaces.slug, slug));
				expect(busy).toHaveLength(1);

				const scoped = await openWorkspaceScope(slug);
				expect(scoped.workspaceId).toBe(busy[0]!.id);
				const viaScope = await scoped.db
					.select({ id: workspaces.id })
					.from(workspaces)
					.where(eq(workspaces.slug, slug));
				expect(viaScope).toHaveLength(1);

				throw new Error('force rollback');
			})
		).rejects.toThrow('force rollback');

		const after = await db.select().from(workspaces).where(eq(workspaces.slug, slug));
		expect(after).toHaveLength(0);
	});

	it('nested withTx uses a savepoint on the same connection and restores db proxy binding after rollback', async () => {
		const outerSlug = 'tx-affinity-outer';
		const innerSlug = 'tx-affinity-inner';

		await withTx(async (tx) => {
			await tx.execute(sql`SELECT set_config('app.org_id', ${DEFAULT_ORGANIZATION_ID}, true)`);
			const outerPid = (await readAffinity(tx)).pid;
			await db.insert(workspaces).values({
				organizationId: DEFAULT_ORGANIZATION_ID,
				slug: outerSlug,
				name: 'Outer',
				description: '',
				icon: '🧪',
				homePath: 'home',
				showDraftsInSidebar: true,
				isDefault: false
			});

			await expect(
				withTx(async () => {
					expect((await readAffinity(db)).pid).toBe(outerPid);
					await db.insert(workspaces).values({
						organizationId: DEFAULT_ORGANIZATION_ID,
						slug: innerSlug,
						name: 'Inner',
						description: '',
						icon: '🧪',
						homePath: 'home',
						showDraftsInSidebar: true,
						isDefault: false
					});
					throw new Error('nested rollback');
				})
			).rejects.toThrow('nested rollback');

			// After a nested rollback the proxy must still target the outer tx.
			expect((await readAffinity(db)).pid).toBe(outerPid);
			const innerRows = await db
				.select({ id: workspaces.id })
				.from(workspaces)
				.where(eq(workspaces.slug, innerSlug));
			expect(innerRows).toHaveLength(0);
			const outerRows = await db
				.select({ id: workspaces.id })
				.from(workspaces)
				.where(eq(workspaces.slug, outerSlug));
			expect(outerRows).toHaveLength(1);
		});

		const after = await db
			.select({ id: workspaces.id })
			.from(workspaces)
			.where(eq(workspaces.slug, outerSlug));
		expect(after).toHaveLength(1);
	});

	it('binds TenantContext to transaction-local app.org_id', async () => {
		const orgRow = await readAffinity(db);
		expect(orgRow.org).toBe(DEFAULT_ORGANIZATION_ID);
		const otherOrgId = '00000000-0000-4000-8000-000000000002';
		const applied = await runWithTenantContext(
			{ orgId: otherOrgId, source: 'host' },
			() =>
				withTx(async (tx) => {
					const result = await tx.execute(
						sql`SELECT current_setting('app.org_id', true) AS org`
					);
					return (result.rows as unknown as Array<{ org: string }>)[0]?.org ?? '';
				})
		);
		expect(applied).toBe(otherOrgId);
		const after = await readAffinity(db);
		expect(after.org).toBe(DEFAULT_ORGANIZATION_ID);
	});

	it('outside withTx every executor resolves to the pooled database', async () => {
		const proxyRow = await readAffinity(db);
		const bootstrapped = await getBootstrappedDb();
		const bootstrapRow = await readAffinity(bootstrapped);
		const scope = await openWorkspaceScope('default');
		const scopeRow = await readAffinity(scope.db);
		expect(bootstrapRow.pid).toBe(proxyRow.pid);
		expect(scopeRow.pid).toBe(proxyRow.pid);
		expect(proxyRow.org).toBe(DEFAULT_ORGANIZATION_ID);
	});
});
