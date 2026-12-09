import { command, query } from '$app/server';
import { z } from 'zod';
import {
	createNoteSchema,
	deleteNoteSchema,
	extractNoteTaskSchema,
	openDailyNoteSchema,
	promoteNoteToPageSchema,
	toggleNoteChecklistSchema,
	toggleNoteFlagSchema,
	updateNoteSchema
} from '#lib/domain/note/note.schema.js';
import {
	assertPagePermission,
	assertPermission
} from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	createNote,
	deleteNote,
	extractNoteToKanbanTask,
	getNoteDetail,
	listWorkspaceNotes,
	openOrCreateDailyNote,
	promoteNoteToWikiPage,
	toggleNoteArchive,
	toggleNoteChecklistItem,
	toggleNotePin,
	updateNote
} from '#lib/server/services/note.service.js';
import { fetchKanbanBoardById, fetchKanbanBoards } from './kanban.remote.js';
import { fetchAllPageSummaries, fetchSidebarTree } from './pages.remote.js';

export const fetchNotes = query(async () => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listWorkspaceNotes(workspace, { view: 'all' });
});

export const fetchNoteById = query(z.string().min(1), async (noteId) => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getNoteDetail(noteId, workspace);
});

export const createNoteCommand = command(createNoteSchema, async (input) => {
	const actor = await assertPermission('notes:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await createNote(input, { id: actor.id, name: actor.name }, workspace);
	await fetchNotes().refresh();
	return created;
});

export const openDailyNoteCommand = command(openDailyNoteSchema, async (input) => {
	const actor = await assertPermission('notes:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await openOrCreateDailyNote(
		input.date,
		{ id: actor.id, name: actor.name },
		workspace
	);
	await Promise.all([fetchNotes().refresh(), fetchNoteById(result.note.id).refresh()]);
	return result;
});

export const updateNoteCommand = command(updateNoteSchema, async (input) => {
	await assertPermission('notes:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await updateNote(input, workspace);
	await Promise.all([fetchNotes().refresh(), fetchNoteById(updated.id).refresh()]);
	return updated;
});

export const toggleNotePinCommand = command(toggleNoteFlagSchema, async ({ id, value }) => {
	await assertPermission('notes:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await toggleNotePin(id, value, workspace);
	await Promise.all([fetchNotes().refresh(), fetchNoteById(updated.id).refresh()]);
	return updated;
});

export const toggleNoteArchiveCommand = command(toggleNoteFlagSchema, async ({ id, value }) => {
	await assertPermission('notes:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await toggleNoteArchive(id, value, workspace);
	await Promise.all([fetchNotes().refresh(), fetchNoteById(updated.id).refresh()]);
	return updated;
});

export const toggleNoteChecklistCommand = command(
	toggleNoteChecklistSchema,
	async ({ id, lineIndex }) => {
		await assertPermission('notes:write');
		const workspace = await resolveActiveWorkspaceSlug();
		const updated = await toggleNoteChecklistItem(id, lineIndex, workspace);
		await Promise.all([fetchNotes().refresh(), fetchNoteById(updated.id).refresh()]);
		return updated;
	}
);

export const deleteNoteCommand = command(deleteNoteSchema, async ({ id }) => {
	await assertPermission('notes:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deleteNote(id, workspace);
	await fetchNotes().refresh();
	return result;
});

export const promoteNoteToPageCommand = command(promoteNoteToPageSchema, async (input) => {
	await assertPermission('notes:write');
	await assertPagePermission('pages:write', input.path);
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await promoteNoteToWikiPage(input, workspace);
	await Promise.all([
		fetchNotes().refresh(),
		fetchNoteById(result.note.id).refresh(),
		fetchSidebarTree().refresh(),
		fetchAllPageSummaries().refresh()
	]);
	return result;
});

export const extractNoteTaskCommand = command(extractNoteTaskSchema, async (input) => {
	const actor = await assertPermission('tasks:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const createdTask = await extractNoteToKanbanTask(input, actor.name, workspace);
	await Promise.all([
		fetchKanbanBoards().refresh(),
		fetchKanbanBoardById(createdTask.boardId).refresh()
	]);
	return createdTask;
});
