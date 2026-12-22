import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	deleteNoteById,
	deleteNotesByWorkspace,
	findAllNotes,
	findDailyNoteByDate,
	findNoteById,
	insertNote,
	searchNotesFullTextBm25,
	toNoteSummary,
	updateNoteRecord
} from './note.repo.js';
import { insertPage } from './page.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('note.repo (PostgreSQL)', () => {
	const ws = 'p1-notes';
	const other = 'p1-notes-other';
	const now = new Date().toISOString();
	let pageId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: ws, name: 'P1 Notes', description: '', icon: '📝', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		await insertWorkspace({
			slug: other, name: 'P1 Notes Other', description: '', icon: '📝', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		pageId = (
			await insertPage({
				workspaceId: ws, path: 'linked-page', title: 'Linked Page', description: '',
				icon: '', content: 'linked', tags: [], publishState: 'published', outboundTargets: [], now
			})
		).id;
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('supports CRUD, daily notes, linked page resolution, search, and workspace isolation', async () => {
		expect(await findAllNotes(ws)).toEqual([]);

		const note = await insertNote({
			workspaceId: ws,
			title: 'Release Checklist',
			content: '# Release\n- [ ] Ship notes\nUniqueNeedle content',
			tags: ['Release', 'OPS', 'release'],
			color: 'amber',
			isPinned: false,
			isArchived: false,
			isDaily: false,
			dailyDate: '',
			linkedPagePath: 'linked-page',
			authorId: 'user:legacy-actor',
			authorName: 'Tester',
			now
		});
		expect(note.workspaceId).toBe(ws);
		expect(note.tags).toEqual(['release', 'ops']);
		expect(note.linkedPagePath).toBe('linked-page');
		expect(note.authorId).toBe('');
		expect(note.color).toBe('amber');
		expect(toNoteSummary(note).checklistTotal).toBe(1);

		const dbNote = await getPool().query<{ linked_page_id: string }>(
			`SELECT linked_page_id FROM notes WHERE id = $1`,
			[note.id]
		);
		expect(dbNote.rows[0]?.linked_page_id).toBe(pageId);

		expect((await findNoteById(note.id, ws))?.title).toBe('Release Checklist');
		expect(await findNoteById(note.id, other)).toBeNull();
		expect(await findNoteById('not-a-uuid', ws)).toBeNull();
		expect(await findAllNotes(other)).toEqual([]);

		const updated = await updateNoteRecord(
			{
				id: note.id,
				title: 'Release Checklist Updated',
				content: '# Release\n- [x] Ship notes\nUniqueNeedle content updated',
				tags: ['Release'],
				color: 'emerald',
				isPinned: true,
				isArchived: false,
				linkedPagePath: 'linked-page',
				now: new Date(Date.now() + 1000).toISOString()
			},
			ws
		);
		expect(updated.title).toBe('Release Checklist Updated');
		expect(updated.isPinned).toBe(true);
		expect(updated.color).toBe('emerald');
		expect(updated.linkedPagePath).toBe('linked-page');

		await expect(
			updateNoteRecord(
				{
					id: note.id,
					title: 'Hijacked',
					content: '',
					tags: [],
					color: 'default',
					isPinned: false,
					isArchived: false,
					linkedPagePath: '',
					now: new Date().toISOString()
				},
				other
			)
		).rejects.toThrow(/Note not found/);

		const daily = await insertNote({
			workspaceId: ws,
			title: 'Daily 2026-12-22',
			content: 'Daily notes',
			tags: ['daily'],
			color: 'sky',
			isPinned: false,
			isArchived: false,
			isDaily: true,
			dailyDate: '2026-12-22',
			linkedPagePath: '',
			authorId: '',
			authorName: 'Tester',
			now
		});
		expect(daily.isDaily).toBe(true);
		expect(daily.dailyDate).toBe('2026-12-22');
		expect((await findDailyNoteByDate('2026-12-22', ws))?.id).toBe(daily.id);
		expect(await findDailyNoteByDate('2026-12-22', other)).toBeNull();
		expect(await findDailyNoteByDate('', ws)).toBeNull();

		expect((await findAllNotes(ws)).map((item) => item.id)).toEqual([updated.id, daily.id]);

		const scores = await searchNotesFullTextBm25('UniqueNeedle', ws);
		expect(scores.get(note.id) ?? 0).toBeGreaterThan(0);
		expect(await searchNotesFullTextBm25('UniqueNeedle', other)).toEqual(new Map());

		await deleteNoteById(note.id, other);
		expect(await findNoteById(note.id, ws)).not.toBeNull();
		await deleteNoteById(note.id, ws);
		expect(await findNoteById(note.id, ws)).toBeNull();

		await deleteNotesByWorkspace(other);
		expect(await findAllNotes(ws)).toHaveLength(1);
		await deleteNotesByWorkspace(ws);
		expect(await findAllNotes(ws)).toEqual([]);
	});
});
