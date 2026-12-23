import { eq } from 'drizzle-orm';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, withTx } from '../db/client.js';
import { pages } from '../db/schema.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { insertComment } from '../repositories/comment.repo.js';
import { insertPage } from '../repositories/page.repo.js';
import { insertWorkspace } from '../repositories/workspace.repo.js';
import { loginUser, registerUser } from './auth.service.js';
import { removeAsset, saveUploadedAsset } from './asset.service.js';
import { openOrCreateDailyNote } from './note.service.js';
import {
	createCustomRole,
	deleteCustomRole,
	listRolesWithUsage,
	updateRole
} from './rbac.service.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('QA batch B: low-risk hardening', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('L-03: serializes first-user admin promotion and rejects unknown-email login consistently', async () => {
		const [first, second] = await Promise.all([
			registerUser({
				name: 'Race User A',
				email: 'race-a@local.kb',
				password: 'password123'
			}),
			registerUser({
				name: 'Race User B',
				email: 'race-b@local.kb',
				password: 'password123'
			})
		]);
		const roles = [first.user.role, second.user.role].sort();
		expect(roles).toEqual(['admin', 'editor']);
		expect(first.user.id).not.toBe(second.user.id);

		await expect(
			loginUser({ email: 'missing-user@local.kb', password: 'password123' })
		).rejects.toThrow(/Invalid email or password/);
		const loggedIn = await loginUser({ email: 'race-a@local.kb', password: 'password123' });
		expect(loggedIn.user.email).toBe('race-a@local.kb');
	});

	it('L-01: nested withTx uses a savepoint instead of opening a second connection', async () => {
		const pool = getPool();
		const workspace = await pool.query<{ id: string }>(
			`SELECT id FROM workspaces WHERE slug = 'default'`
		);
		const workspaceId = workspace.rows[0]!.id;

		await withTx(async (tx) => {
			await tx.insert(pages).values({
				workspaceId,
				slug: 'nested/outer-page',
				title: 'Outer Page'
			});
			await expect(
				withTx(async (innerTx) => {
					await innerTx.insert(pages).values({
						workspaceId,
						slug: 'nested/inner-page',
						title: 'Inner Page'
					});
					throw new Error('inner rollback only');
				})
			).rejects.toThrow(/inner rollback only/);
		});

		const rows = await pool.query<{ slug: string }>(
			`SELECT slug FROM pages WHERE workspace_id = $1 AND slug LIKE 'nested/%' ORDER BY slug`,
			[workspaceId]
		);
		expect(rows.rows.map((row) => row.slug)).toEqual(['nested/outer-page']);

		// Nested success commits with outer; outer failure rolls back everything.
		await expect(
			withTx(async (tx) => {
				await withTx(async (innerTx) => {
					await innerTx.insert(pages).values({
						workspaceId,
						slug: 'nested/outer-rollback',
						title: 'Outer Rollback'
					});
				});
				throw new Error('outer rollback');
			})
		).rejects.toThrow(/outer rollback/);
		const rolledBack = await pool.query<{ count: number }>(
			`SELECT count(*)::int AS count FROM pages WHERE workspace_id = $1 AND slug = 'nested/outer-rollback'`,
			[workspaceId]
		);
		expect(rolledBack.rows[0]?.count).toBe(0);
	});

	it('L-07: cleans up orphan asset files when DB insert fails and removes DB row before file', async () => {
		const tempDir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-asset-low-'));
		const previousAssetsDir = process.env.WIKI_ASSETS_DIR;
		process.env.WIKI_ASSETS_DIR = tempDir;
		try {
			const pngBytes = Buffer.from([
				0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
			]);
			const failedFile = new File([pngBytes], 'orphan.png', { type: 'image/png' });
			await expect(saveUploadedAsset(failedFile, 'missing-workspace')).rejects.toThrow(
				/Workspace/
			);
			expect(await readdir(tempDir)).toEqual([]);

			const savedFile = new File([pngBytes], 'saved.png', { type: 'image/png' });
			const saved = await saveUploadedAsset(savedFile, 'default');
			expect((await readdir(tempDir)).length).toBe(1);
			const removed = await removeAsset(saved.id, 'default');
			expect(removed.deletedId).toBe(saved.id);
			// Deletion is asynchronous via the asset.delete pg-boss job; wait for
			// the worker to remove the object before the DB row.
			let rows = await getPool().query('SELECT id FROM assets WHERE id = $1', [saved.id]);
			for (let attempt = 0; attempt < 80 && rows.rows.length > 0; attempt += 1) {
				await new Promise((resolve) => setTimeout(resolve, 100));
				rows = await getPool().query('SELECT id FROM assets WHERE id = $1', [saved.id]);
			}
			expect(rows.rows).toHaveLength(0);
			expect(await readdir(tempDir)).toEqual([]);
		} finally {
			if (previousAssetsDir === undefined) delete process.env.WIKI_ASSETS_DIR;
			else process.env.WIKI_ASSETS_DIR = previousAssetsDir;
			await rm(tempDir, { recursive: true, force: true });
		}
	});

	it('L-10: rejects comment parentId from another workspace or another page', async () => {
		const now = new Date().toISOString();
		await insertWorkspace({
			slug: 'comment-ws-a',
			name: 'Comment WS A',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now
		});
		await insertWorkspace({
			slug: 'comment-ws-b',
			name: 'Comment WS B',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now
		});
		const pageA = await insertPage({
			workspaceId: 'comment-ws-a',
			path: 'page-a',
			title: 'Page A',
			description: '',
			icon: '',
			content: '',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now
		});
		const pageA2 = await insertPage({
			workspaceId: 'comment-ws-a',
			path: 'page-a2',
			title: 'Page A2',
			description: '',
			icon: '',
			content: '',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now
		});
		const pageB = await insertPage({
			workspaceId: 'comment-ws-b',
			path: 'page-b',
			title: 'Page B',
			description: '',
			icon: '',
			content: '',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now
		});
		const root = await insertComment({
			workspaceId: 'comment-ws-a',
			pageId: pageA.id,
			parentId: null,
			authorId: 'legacy-author',
			authorName: 'Tester',
			body: 'root',
			quoteText: '',
			sectionId: '',
			now
		});

		await expect(
			insertComment({
				workspaceId: 'comment-ws-b',
				pageId: pageB.id,
				parentId: root.id,
				authorId: 'legacy-author',
				authorName: 'Tester',
				body: 'cross-workspace reply',
				quoteText: '',
				sectionId: '',
				now
			})
		).rejects.toThrow(/Parent comment not found in the same workspace\/page/);

		await expect(
			insertComment({
				workspaceId: 'comment-ws-a',
				pageId: pageA2.id,
				parentId: root.id,
				authorId: 'legacy-author',
				authorName: 'Tester',
				body: 'wrong-page reply',
				quoteText: '',
				sectionId: '',
				now
			})
		).rejects.toThrow(/Parent comment not found in the same workspace\/page/);

		const reply = await insertComment({
			workspaceId: 'comment-ws-a',
			pageId: pageA.id,
			parentId: root.id,
			authorId: 'legacy-author',
			authorName: 'Tester',
			body: 'valid reply',
			quoteText: '',
			sectionId: '',
			now
		});
		expect(reply.parentId).toBe(root.id);
	});

	it('L-09: scopes custom role CRUD/list to the active workspace', async () => {
		const now = new Date().toISOString();
		await insertWorkspace({
			slug: 'rbac-ws-a',
			name: 'RBAC WS A',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now
		});
		await insertWorkspace({
			slug: 'rbac-ws-b',
			name: 'RBAC WS B',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now
		});
		const roleA = await createCustomRole(
			{
				slug: 'shared-custom',
				name: 'Shared A',
				description: '',
				permissions: ['pages:read'],
				pageRules: []
			},
			'rbac-ws-a'
		);
		const roleB = await createCustomRole(
			{
				slug: 'shared-custom',
				name: 'Shared B',
				description: '',
				permissions: ['pages:read', 'comments:read'],
				pageRules: []
			},
			'rbac-ws-b'
		);
		expect(roleA.id).not.toBe(roleB.id);
		expect(roleA.name).toBe('Shared A');
		expect(roleB.name).toBe('Shared B');

		const listA = await listRolesWithUsage('rbac-ws-a');
		const listB = await listRolesWithUsage('rbac-ws-b');
		expect(listA.find((role) => role.slug === 'shared-custom')?.id).toBe(roleA.id);
		expect(listB.find((role) => role.slug === 'shared-custom')?.id).toBe(roleB.id);
		const defaultList = await listRolesWithUsage('default');
		expect(defaultList.some((role) => role.slug === 'shared-custom')).toBe(false);

		const updatedA = await updateRole(
			{
				slug: 'shared-custom',
				name: 'Shared A Updated',
				description: 'Only A',
				permissions: ['pages:read', 'comments:read'],
				pageRules: []
			},
			'rbac-ws-a'
		);
		expect(updatedA.name).toBe('Shared A Updated');
		const listBAfterUpdate = await listRolesWithUsage('rbac-ws-b');
		expect(listBAfterUpdate.find((role) => role.slug === 'shared-custom')?.name).toBe('Shared B');

		await deleteCustomRole('shared-custom', 'rbac-ws-a');
		expect((await listRolesWithUsage('rbac-ws-a')).some((role) => role.slug === 'shared-custom')).toBe(
			false
		);
		expect((await listRolesWithUsage('rbac-ws-b')).some((role) => role.slug === 'shared-custom')).toBe(
			true
		);
	});

	it('L-08: concurrent createDailyNote catches unique violation and returns the existing daily note', async () => {
		const actor = { id: 'legacy-local', name: 'Tester' };
		const [first, second] = await Promise.all([
			openOrCreateDailyNote('2030-01-02', actor, 'default'),
			openOrCreateDailyNote('2030-01-02', actor, 'default')
		]);
		expect(first.note.id).toBe(second.note.id);
		expect([first.created, second.created].sort()).toEqual([false, true]);
	});

	it('L-02: trigram candidate predicates are index-usable (GIN trigram plan)', async () => {
		const { createMigrationPool } = await import('../db/bootstrap.js');
		const pool = createMigrationPool();
		const client = await pool.connect();
		try {
			// Forced RLS acts as a security barrier for non-leakproof trigram
			// operators; temporarily bypass FORCE as the table owner inside a
			// rolled-back transaction to verify the GIN indexes are usable.
			await client.query('BEGIN');
			await client.query('ALTER TABLE pages NO FORCE ROW LEVEL SECURITY');
			await client.query('SET LOCAL enable_seqscan = off');
			const titlePlan = await client.query<{ 'QUERY PLAN': string }>(
				`EXPLAIN SELECT id FROM pages WHERE title % 'postgresql'`
			);
			const titleText = titlePlan.rows.map((row) => row['QUERY PLAN']).join('\n');
			expect(titleText).toContain('pages_title_trgm_gin_idx');
			const slugPlan = await client.query<{ 'QUERY PLAN': string }>(
				`EXPLAIN SELECT id FROM pages WHERE slug % 'home'`
			);
			const slugText = slugPlan.rows.map((row) => row['QUERY PLAN']).join('\n');
			expect(slugText).toContain('pages_slug_trgm_gin_idx');
			await client.query('ROLLBACK');
		} finally {
			try {
				await client.query('ROLLBACK');
			} catch {
				// Transaction already rolled back.
			}
			client.release();
			await pool.end().catch(() => undefined);
		}
	});
});
