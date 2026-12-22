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
			expect(await readdir(tempDir)).toEqual([]);
			const rows = await getPool().query('SELECT id FROM assets WHERE id = $1', [saved.id]);
			expect(rows.rows).toHaveLength(0);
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
});
