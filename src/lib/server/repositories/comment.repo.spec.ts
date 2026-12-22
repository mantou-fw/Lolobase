import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	deleteCommentAndReplies,
	deleteCommentsByPageId,
	deleteCommentsByWorkspace,
	findCommentById,
	insertComment,
	listCommentsByPageId,
	setCommentResolvedFlag
} from './comment.repo.js';
import { insertPage } from './page.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('comment.repo (PostgreSQL)', () => {
	const ws = 'p1-comments';
	const other = 'p1-comments-other';
	let pageId = '';
	const now = new Date().toISOString();

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: ws, name: 'P1 Comments', description: '', icon: '💬', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		await insertWorkspace({
			slug: other, name: 'P1 Comments Other', description: '', icon: '💬', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		const page = await insertPage({
			workspaceId: ws, path: 'home', title: 'Comments Home', description: '', icon: '',
			content: 'Body', tags: [], publishState: 'published', outboundTargets: [], now
		});
		pageId = page.id;
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('supports threaded comments, resolve, cascade delete, and workspace isolation', async () => {
		expect(await listCommentsByPageId(pageId, ws)).toEqual([]);
		expect(await listCommentsByPageId(pageId, other)).toEqual([]);

		const root = await insertComment({
			workspaceId: ws,
			pageId,
			parentId: null,
			authorId: 'user:legacy-actor',
			authorName: 'Local Author',
			body: 'Root comment',
			quoteText: 'Body',
			sectionId: 'sec-1',
			now
		});
		expect(root.workspaceId).toBe(ws);
		expect(root.pageId).toBe(pageId);
		expect(root.authorId).toBe('');
		expect(root.isResolved).toBe(false);

		const reply = await insertComment({
			workspaceId: ws,
			pageId,
			parentId: root.id,
			authorId: 'user:legacy-actor',
			authorName: 'Replier',
			body: 'Reply comment',
			quoteText: '',
			sectionId: '',
			now: new Date(Date.now() + 1000).toISOString()
		});
		expect(reply.parentId).toBe(root.id);

		const listed = await listCommentsByPageId(pageId, ws);
		expect(listed.map((item) => item.id)).toEqual([root.id, reply.id]);
		expect((await findCommentById(root.id, ws))?.body).toBe('Root comment');
		expect(await findCommentById(root.id, other)).toBeNull();
		expect(await findCommentById('not-a-uuid', ws)).toBeNull();

		const resolved = await setCommentResolvedFlag(root.id, true, ws);
		expect(resolved.isResolved).toBe(true);
		await expect(setCommentResolvedFlag(root.id, false, other)).rejects.toThrow(
			/Comment not found/
		);
		expect((await findCommentById(root.id, ws))?.isResolved).toBe(true);

		// Cross-workspace parent/page checks reject writes.
		await expect(
			insertComment({
				workspaceId: other,
				pageId,
				parentId: null,
				authorId: '',
				authorName: 'Intruder',
				body: 'Cross tenant',
				quoteText: '',
				sectionId: '',
				now
			})
		).rejects.toThrow(/Page not found/);

		// Deleting root removes replies via parent_id ON DELETE CASCADE.
		await deleteCommentAndReplies(root.id, other);
		expect((await listCommentsByPageId(pageId, ws)).length).toBe(2);
		await deleteCommentAndReplies(root.id, ws);
		expect(await listCommentsByPageId(pageId, ws)).toEqual([]);
		const remaining = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM comments WHERE page_id = $1`,
			[pageId]
		);
		expect(remaining.rows[0]?.count).toBe(0);

		const second = await insertComment({
			workspaceId: ws,
			pageId,
			parentId: null,
			authorId: '',
			authorName: 'Local Author',
			body: 'Second',
			quoteText: '',
			sectionId: '',
			now
		});
		await deleteCommentsByPageId(pageId, other);
		expect(await findCommentById(second.id, ws)).not.toBeNull();
		await deleteCommentsByPageId(pageId, ws);
		expect(await listCommentsByPageId(pageId, ws)).toEqual([]);

		await insertComment({
			workspaceId: ws,
			pageId,
			parentId: null,
			authorId: '',
			authorName: 'Local Author',
			body: 'Third',
			quoteText: '',
			sectionId: '',
			now
		});
		await deleteCommentsByWorkspace(ws);
		expect(await listCommentsByPageId(pageId, ws)).toEqual([]);
	});
});
