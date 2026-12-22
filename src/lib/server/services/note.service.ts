import {
	buildDailyNoteTemplate,
	buildDailyNoteTitle,
	formatDailyDate,
	parseMarkdownChecklists,
	toggleChecklistItemAtLine
} from '../../domain/note/note-checklist.js';
import type {
	CreateNoteInput,
	ExtractNoteTaskInput,
	PromoteNoteToPageInput,
	UpdateNoteInput
} from '../../domain/note/note.schema.js';
import type { NoteDetail, NoteListFilter, NoteSummary } from '../../domain/note/note.types.js';
import type { KanbanTask } from '../../domain/kanban/kanban.types.js';
import type { PageDetail } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	deleteNoteById,
	findAllNotes,
	findDailyNoteByDate,
	findNoteById,
	insertNote,
	toNoteSummary,
	updateNoteRecord,
	type NoteRow
} from '../repositories/note.repo.js';
import { createTask } from './kanban.service.js';
import { renderMarkdownDocument } from './markdown.service.js';
import { createPage } from './page.service.js';

function isUniqueViolation(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const candidate = error as { code?: string; cause?: unknown };
	if (candidate.code === '23505') return true;
	return candidate.cause ? isUniqueViolation(candidate.cause) : false;
}

function toNoteDetail(row: NoteRow): NoteDetail {
	const summary = toNoteSummary(row);
	const checklist = parseMarkdownChecklists(row.content);
	const rendered = renderMarkdownDocument(row.content);
	return {
		...summary,
		content: row.content,
		renderedHtml: rendered.html,
		checklist
	};
}

export async function listWorkspaceNotes(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	filter: NoteListFilter = {}
): Promise<NoteSummary[]> {
	const rows = await findAllNotes(workspaceId);
	const view = filter.view ?? 'active';
	const tagFilter = filter.tag?.trim().toLowerCase() ?? '';
	const queryFilter = filter.query?.trim().toLowerCase() ?? '';

	return rows
		.filter((row) => {
			if (view === 'active' && row.isArchived) return false;
			if (view === 'pinned' && (!row.isPinned || row.isArchived)) return false;
			if (view === 'daily' && (!row.isDaily || row.isArchived)) return false;
			if (view === 'archived' && !row.isArchived) return false;

			if (tagFilter && !row.tags.some((t) => t.toLowerCase() === tagFilter)) {
				return false;
			}

			if (queryFilter) {
				const haystack = `${row.title}\n${row.content}\n${row.tags.join(' ')}`.toLowerCase();
				if (!haystack.includes(queryFilter)) return false;
			}

			return true;
		})
		.map(toNoteSummary);
}

export async function getNoteDetail(
	noteId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteDetail | null> {
	const row = await findNoteById(noteId, workspaceId);
	if (!row || row.workspaceId !== workspaceId) return null;
	return toNoteDetail(row);
}

export async function createNote(
	input: CreateNoteInput,
	actor: { id: string; name: string },
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteDetail> {
	const title = input.title.trim() || 'Untitled Note';
	const created = await insertNote({
		workspaceId,
		title,
		content: input.content,
		tags: input.tags,
		color: input.color,
		isPinned: input.isPinned,
		isArchived: false,
		isDaily: false,
		dailyDate: '',
		linkedPagePath: input.linkedPagePath,
		authorId: actor.id,
		authorName: actor.name,
		now: new Date().toISOString()
	});
	return toNoteDetail(created);
}

export async function openOrCreateDailyNote(
	dateInput: string | undefined,
	actor: { id: string; name: string },
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ note: NoteDetail; created: boolean }> {
	const dailyDate = dateInput || formatDailyDate();
	const existing = await findDailyNoteByDate(dailyDate, workspaceId);
	if (existing) {
		return { note: toNoteDetail(existing), created: false };
	}

	try {
		const created = await insertNote({
			workspaceId,
			title: buildDailyNoteTitle(dailyDate),
			content: buildDailyNoteTemplate(dailyDate),
			tags: ['daily'],
			color: 'sky',
			isPinned: false,
			isArchived: false,
			isDaily: true,
			dailyDate,
			linkedPagePath: '',
			authorId: actor.id,
			authorName: actor.name,
			now: new Date().toISOString()
		});

		return { note: toNoteDetail(created), created: true };
	} catch (error) {
		if (isUniqueViolation(error)) {
			const raced = await findDailyNoteByDate(dailyDate, workspaceId);
			if (raced) return { note: toNoteDetail(raced), created: false };
		}
		throw error;
	}
}

export async function updateNote(
	input: UpdateNoteInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteDetail> {
	const existing = await findNoteById(input.id, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Note not found in active workspace');
	}

	const updated = await updateNoteRecord(
		{
			id: existing.id,
			title: input.title.trim() || 'Untitled Note',
			content: input.content,
			tags: input.tags,
			color: input.color,
			isPinned: input.isPinned ?? existing.isPinned,
			isArchived: input.isArchived ?? existing.isArchived,
			linkedPagePath: input.linkedPagePath,
			now: new Date().toISOString()
		},
		workspaceId
	);
	return toNoteDetail(updated);
}

export async function toggleNotePin(
	noteId: string,
	isPinned: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteDetail> {
	const existing = await findNoteById(noteId, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Note not found in active workspace');
	}

	const updated = await updateNoteRecord(
		{
			id: existing.id,
			title: existing.title,
			content: existing.content,
			tags: existing.tags,
			color: existing.color,
			isPinned,
			isArchived: existing.isArchived,
			linkedPagePath: existing.linkedPagePath,
			now: new Date().toISOString()
		},
		workspaceId
	);
	return toNoteDetail(updated);
}

export async function toggleNoteArchive(
	noteId: string,
	isArchived: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteDetail> {
	const existing = await findNoteById(noteId, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Note not found in active workspace');
	}

	const updated = await updateNoteRecord(
		{
			id: existing.id,
			title: existing.title,
			content: existing.content,
			tags: existing.tags,
			color: existing.color,
			isPinned: isArchived ? false : existing.isPinned,
			isArchived,
			linkedPagePath: existing.linkedPagePath,
			now: new Date().toISOString()
		},
		workspaceId
	);
	return toNoteDetail(updated);
}

export async function toggleNoteChecklistItem(
	noteId: string,
	lineIndex: number,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteDetail> {
	const existing = await findNoteById(noteId, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Note not found in active workspace');
	}

	const nextContent = toggleChecklistItemAtLine(existing.content, lineIndex);
	const updated = await updateNoteRecord(
		{
			id: existing.id,
			title: existing.title,
			content: nextContent,
			tags: existing.tags,
			color: existing.color,
			isPinned: existing.isPinned,
			isArchived: existing.isArchived,
			linkedPagePath: existing.linkedPagePath,
			now: new Date().toISOString()
		},
		workspaceId
	);
	return toNoteDetail(updated);
}

export async function deleteNote(
	noteId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	const existing = await findNoteById(noteId, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Note not found in active workspace');
	}
	await deleteNoteById(existing.id, workspaceId);
	return { deletedId: existing.id };
}

export async function promoteNoteToWikiPage(
	input: PromoteNoteToPageInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ page: PageDetail; note: NoteDetail }> {
	const existing = await findNoteById(input.noteId, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Note not found in active workspace');
	}

	const page = await createPage(
		{
			path: input.path,
			title: input.title,
			description: input.description,
			icon: existing.isDaily ? '📅' : '📝',
			content: existing.content || `# ${input.title}\n`,
			tags: existing.tags,
			publishState: input.publishState,
			reason: `Promoted from note "${existing.title}"`
		},
		workspaceId
	);

	const updated = await updateNoteRecord(
		{
			id: existing.id,
			title: existing.title,
			content: existing.content,
			tags: existing.tags,
			color: existing.color,
			isPinned: existing.isPinned,
			isArchived: existing.isArchived,
			linkedPagePath: page.path,
			now: new Date().toISOString()
		},
		workspaceId
	);

	return { page, note: toNoteDetail(updated) };
}

export async function extractNoteToKanbanTask(
	input: ExtractNoteTaskInput,
	actorName: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask> {
	const existing = await findNoteById(input.noteId, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Note not found in active workspace');
	}

	return createTask(
		{
			boardId: input.boardId,
			columnId: input.columnId,
			title: input.title,
			description: input.description,
			priority: input.priority,
			dueDate: '',
			tags: existing.tags,
			assigneeId: '',
			assigneeName: '',
			checklist: [],
			linkedPagePath: existing.linkedPagePath,
			linkedNoteId: existing.id
		},
		actorName,
		workspaceId
	);
}
