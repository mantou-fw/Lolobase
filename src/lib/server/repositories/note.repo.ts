import { buildNoteExcerpt, parseMarkdownChecklists } from '../../domain/note/note-checklist.js';
import { NOTE_COLORS, type NoteColor, type NoteSummary } from '../../domain/note/note.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { entityId, toIdString, toIsoString } from '../db/record-id.js';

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

interface RawNoteRecord {
	id: unknown;
	workspace_id?: string;
	title?: string;
	content?: string;
	tags?: string[];
	color?: string;
	is_pinned?: boolean;
	is_archived?: boolean;
	is_daily?: boolean;
	daily_date?: string;
	linked_page_path?: string;
	author_id?: string;
	author_name?: string;
	created_at?: unknown;
	updated_at?: unknown;
}

function toNoteColor(raw: string | undefined): NoteColor {
	return NOTE_COLORS.includes(raw as NoteColor) ? (raw as NoteColor) : 'default';
}

function mapRawToNoteRow(raw: RawNoteRecord): NoteRow {
	return {
		id: toIdString(raw.id),
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		title: raw.title ?? '',
		content: raw.content ?? '',
		tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
		color: toNoteColor(raw.color),
		isPinned: Boolean(raw.is_pinned),
		isArchived: Boolean(raw.is_archived),
		isDaily: Boolean(raw.is_daily),
		dailyDate: raw.daily_date ?? '',
		linkedPagePath: raw.linked_page_path ?? '',
		authorId: raw.author_id ?? '',
		authorName: raw.author_name || 'Local Author',
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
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

export async function listActiveNoteHeaders(workspaceId: string): Promise<NoteRow[]> {
	const [rows] = await runQuery<[RawNoteRecord[]]>(
		await getDb(),
		'SELECT * OMIT content FROM note WHERE workspace_id = $ws AND is_archived = false;',
		{ ws: workspaceId }
	);
	return rows.map(mapRawToNoteRow);
}

export async function findAllNotes(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteRow[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawNoteRecord[]]>(
		db,
		'SELECT * FROM note WHERE workspace_id = $ws ORDER BY is_pinned DESC, updated_at DESC;',
		{ ws: workspaceId }
	);
	return (rows ?? []).map(mapRawToNoteRow);
}

export async function findNoteById(noteId: string): Promise<NoteRow | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawNoteRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('note', noteId)
	});
	const first = rows?.[0];
	return first ? mapRawToNoteRow(first) : null;
}

export async function findDailyNoteByDate(
	dailyDate: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<NoteRow | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawNoteRecord[]]>(
		db,
		'SELECT * FROM note WHERE workspace_id = $ws AND is_daily = true AND daily_date = $dailyDate LIMIT 1;',
		{ ws: workspaceId, dailyDate }
	);
	const first = rows?.[0];
	return first ? mapRawToNoteRow(first) : null;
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
	const db = await getDb();
	const [rows] = await runQuery<[RawNoteRecord[]]>(
		db,
		`CREATE note SET
			workspace_id = $workspaceId,
			title = $title,
			content = $content,
			tags = $tags,
			color = $color,
			is_pinned = $isPinned,
			is_archived = $isArchived,
			is_daily = $isDaily,
			daily_date = $dailyDate,
			linked_page_path = $linkedPagePath,
			author_id = $authorId,
			author_name = $authorName,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create note');
	return mapRawToNoteRow(created);
}

export async function updateNoteRecord(input: {
	id: string;
	title: string;
	content: string;
	tags: string[];
	color: NoteColor;
	isPinned: boolean;
	isArchived: boolean;
	linkedPagePath: string;
	now: string;
}): Promise<NoteRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawNoteRecord[]]>(
		db,
		`UPDATE $id SET
			title = $title,
			content = $content,
			tags = $tags,
			color = $color,
			is_pinned = $isPinned,
			is_archived = $isArchived,
			linked_page_path = $linkedPagePath,
			updated_at = $now
		RETURN AFTER;`,
		{
			id: entityId('note', input.id),
			title: input.title,
			content: input.content,
			tags: input.tags,
			color: input.color,
			isPinned: input.isPinned,
			isArchived: input.isArchived,
			linkedPagePath: input.linkedPagePath,
			now: input.now
		}
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Note not found');
	return mapRawToNoteRow(updated);
}

export async function deleteNoteById(noteId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: entityId('note', noteId) });
}

export async function deleteNotesByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE note WHERE workspace_id = $ws;', { ws: workspaceId });
}

interface RawNoteBm25Hit {
	id: unknown;
	title_score?: number;
	content_score?: number;
}

export async function searchNotesFullTextBm25(
	rawQuery: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<Map<string, number>> {
	const cleaned = rawQuery.trim();
	const scoreMap = new Map<string, number>();
	if (cleaned.length < 2) return scoreMap;

	try {
		const db = await getDb();
		const [rows] = await runQuery<[RawNoteBm25Hit[]]>(
			db,
			`SELECT
				id,
				search::score(0) AS title_score,
				search::score(1) AS content_score
			FROM note
			WHERE workspace_id = $ws
				AND (title @0@ $q OR content @1@ $q);`,
			{ ws: workspaceId, q: cleaned }
		);

		for (const row of rows ?? []) {
			const id = toIdString(row.id);
			const weighted =
				(Number(row.title_score) || 0) * 3.0 + (Number(row.content_score) || 0) * 1.2;
			if (weighted > 0) {
				scoreMap.set(id, weighted);
			}
		}
	} catch {
		// Fall back cleanly to hybrid fuzzy scorer
	}

	return scoreMap;
}
