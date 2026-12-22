import { and, desc, eq, sql } from 'drizzle-orm';
import { buildNoteExcerpt, parseMarkdownChecklists } from '../../domain/note/note-checklist.js';
import { NOTE_COLORS, type NoteColor, type NoteSummary } from '../../domain/note/note.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { isValidUuid } from '../db/record-id.js';
import { notes, pages, type NoteRow as NoteTableRow } from '../db/schema.js';
import type { WorkspaceExecutor } from './workspace-scope.js';
import { findWorkspaceScope, openWorkspaceScope } from './workspace-scope.js';

export interface NoteRow {
	id: string;
	workspaceId: string;
	title: string;
	content: string;
	tags: string[];
	color: NoteColor;
	isPinned: boolean;
	isArchived: boolean;
	isDaily: boolean;
	dailyDate: string;
	linkedPagePath: string;
	authorId: string;
	authorName: string;
	createdAt: string;
	updatedAt: string;
}

function toNullableUuid(value: string | null | undefined): string | null {
	return value && isValidUuid(value) ? value : null;
}

function toNoteColor(raw: string | undefined): NoteColor {
	return NOTE_COLORS.includes(raw as NoteColor) ? (raw as NoteColor) : 'default';
}

function mapRowToNoteRow(
	row: NoteTableRow,
	workspaceSlug: string,
	linkedPagePath: string | null
): NoteRow {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		title: row.title ?? '',
		content: row.content ?? '',
		tags: Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === 'string') : [],
		color: toNoteColor(row.color),
		isPinned: row.isPinned,
		isArchived: row.isArchived,
		isDaily: row.isDaily,
		dailyDate: row.dailyDate ?? '',
		linkedPagePath: linkedPagePath ?? '',
		authorId: row.authorId ?? '',
		authorName: row.authorName || 'Local Author',
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	};
}

function selectNoteRows(executor: WorkspaceExecutor, where: ReturnType<typeof and> | ReturnType<typeof eq>) {
	return executor
		.select({ note: notes, linkedPagePath: pages.slug })
		.from(notes)
		.leftJoin(
			pages,
			and(eq(notes.linkedPageId, pages.id), eq(notes.workspaceId, pages.workspaceId))
		)
		.where(where);
}

async function resolveLinkedPageId(
	executor: WorkspaceExecutor,
	workspaceId: string,
	linkedPagePath: string
): Promise<string | null> {
	if (!linkedPagePath) return null;
	const [page] = await executor
		.select({ id: pages.id })
		.from(pages)
		.where(and(eq(pages.workspaceId, workspaceId), eq(pages.slug, linkedPagePath)))
		.limit(1);
	return page?.id ?? null;
}

export function toNoteSummary(row: NoteRow): NoteSummary {
	const checklist = parseMarkdownChecklists(row.content);
	return {
		id: row.id,
		workspaceId: row.workspaceId,
		title: row.title,
		excerpt: buildNoteExcerpt(row.content),
		tags: row.tags,
		color: row.color,
		isPinned: row.isPinned,
		isArchived: row.isArchived,
		isDaily: row.isDaily,
		dailyDate: row.dailyDate,
		linkedPagePath: row.linkedPagePath,
		checklistTotal: checklist.total,
		checklistCompleted: checklist.completed,
		authorId: row.authorId,
		authorName: row.authorName,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

export async function findAllNotes(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteRow[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await selectNoteRows(db, eq(notes.workspaceId, wsUuid)).orderBy(
		desc(notes.isPinned),
		desc(notes.updatedAt)
	);
	return rows.map((row) => mapRowToNoteRow(row.note, workspaceId, row.linkedPagePath));
}

export async function findNoteById(
	noteId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteRow | null> {
	if (!isValidUuid(noteId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const rows = await selectNoteRows(
		db,
		and(eq(notes.workspaceId, wsUuid), eq(notes.id, noteId))
	).limit(1);
	const row = rows[0];
	return row ? mapRowToNoteRow(row.note, workspaceId, row.linkedPagePath) : null;
}

export async function findDailyNoteByDate(
	dailyDate: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteRow | null> {
	if (!dailyDate) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const rows = await selectNoteRows(
		db,
		and(
			eq(notes.workspaceId, wsUuid),
			eq(notes.isDaily, true),
			eq(notes.dailyDate, dailyDate)
		)
	).limit(1);
	const row = rows[0];
	return row ? mapRowToNoteRow(row.note, workspaceId, row.linkedPagePath) : null;
}

export async function insertNote(input: {
	workspaceId: string;
	title: string;
	content: string;
	tags: string[];
	color: NoteColor;
	isPinned: boolean;
	isArchived: boolean;
	isDaily: boolean;
	dailyDate: string;
	linkedPagePath: string;
	authorId: string;
	authorName: string;
	now: string;
}): Promise<NoteRow> {
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	const linkedPageId = await resolveLinkedPageId(db, wsUuid, input.linkedPagePath);
	const now = new Date(input.now);
	const [created] = await db
		.insert(notes)
		.values({
			workspaceId: wsUuid,
			title: input.title,
			content: input.content,
			tags: [...new Set(input.tags.map((tag) => tag.toLowerCase()))],
			color: toNoteColor(input.color),
			isPinned: input.isPinned,
			isArchived: input.isArchived,
			isDaily: input.isDaily,
			dailyDate: input.dailyDate || null,
			linkedPageId,
			authorId: toNullableUuid(input.authorId),
			authorName: input.authorName,
			createdAt: now,
			updatedAt: now
		})
		.returning();
	if (!created) throw new Error('Failed to create note');
	const row = await findNoteById(created.id, input.workspaceId);
	if (!row) throw new Error('Failed to create note');
	return row;
}

export async function updateNoteRecord(
	input: {
		id: string;
		title: string;
		content: string;
		tags: string[];
		color: NoteColor;
		isPinned: boolean;
		isArchived: boolean;
		linkedPagePath: string;
		now: string;
	},
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteRow> {
	if (!isValidUuid(input.id)) throw new Error('Note not found');
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const linkedPageId = await resolveLinkedPageId(db, wsUuid, input.linkedPagePath);
	const [updated] = await db
		.update(notes)
		.set({
			title: input.title,
			content: input.content,
			tags: [...new Set(input.tags.map((tag) => tag.toLowerCase()))],
			color: toNoteColor(input.color),
			isPinned: input.isPinned,
			isArchived: input.isArchived,
			linkedPageId,
			updatedAt: new Date(input.now)
		})
		.where(and(eq(notes.workspaceId, wsUuid), eq(notes.id, input.id)))
		.returning({ id: notes.id });
	if (!updated) throw new Error('Note not found');
	const row = await findNoteById(input.id, workspaceId);
	if (!row) throw new Error('Note not found');
	return row;
}

export async function deleteNoteById(
	noteId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(noteId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(notes).where(and(eq(notes.workspaceId, wsUuid), eq(notes.id, noteId)));
}

export async function deleteNotesByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(notes).where(eq(notes.workspaceId, wsUuid));
}

export async function searchNotesFullTextBm25(
	rawQuery: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<Map<string, number>> {
	const cleaned = rawQuery.trim();
	const scoreMap = new Map<string, number>();
	if (cleaned.length < 2) return scoreMap;

	try {
		const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
		if (!wsUuid) return scoreMap;
		const likePattern = `%${cleaned.replace(/[\\%_]/g, '\\$&')}%`;
		const searchVector = sql`to_tsvector('simple', coalesce(${notes.title}, '') || ' ' || coalesce(${notes.content}, ''))`;
		const webTsQuery = sql`websearch_to_tsquery('simple', ${cleaned})`;
		const plainTsQuery = sql`plainto_tsquery('simple', ${cleaned})`;
		const rows = await db
			.select({
				id: notes.id,
				score: sql<number>`(
					greatest(
						ts_rank(${searchVector}, ${webTsQuery}),
						ts_rank(${searchVector}, ${plainTsQuery})
					) * 20.0
					+ similarity(${notes.title}, ${cleaned}) * 8.0
					+ similarity(${notes.content}, ${cleaned}) * 3.0
					+ CASE WHEN ${notes.title} ILIKE ${likePattern} THEN 6.0 ELSE 0.0 END
					+ CASE WHEN ${notes.content} ILIKE ${likePattern} THEN 2.0 ELSE 0.0 END
				)::float8`
			})
			.from(notes)
			.where(
				and(
					eq(notes.workspaceId, wsUuid),
					sql`(
						${searchVector} @@ ${webTsQuery}
						OR ${searchVector} @@ ${plainTsQuery}
						OR ${notes.title} ILIKE ${likePattern}
						OR ${notes.content} ILIKE ${likePattern}
						OR similarity(${notes.title}, ${cleaned}) > 0.12
					)`
				)
			);
		for (const row of rows) {
			const score = Number(row.score);
			if (Number.isFinite(score) && score > 0) scoreMap.set(row.id, score);
		}
	} catch {
		// Fall back cleanly to hybrid fuzzy scorer.
	}
	return scoreMap;
}
