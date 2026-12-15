import { parseKanbanColumns, parseTaskChecklist } from '../../domain/kanban/kanban.schema.js';
import {
	TASK_PRIORITIES,
	type KanbanColumn,
	type KanbanTask,
	type TaskChecklistItem,
	type TaskPriority
} from '../../domain/kanban/kanban.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { entityId, toIdString, toIsoString } from '../db/record-id.js';

export interface KanbanBoardRow {
	id: string;
	workspaceId: string;
	title: string;
	description: string;
	icon: string;
	columns: KanbanColumn[];
	isDefault: boolean;
	createdBy: string;
	createdAt: string;
	updatedAt: string;
}

interface RawBoardRecord {
	id: unknown;
	workspace_id?: string;
	title: string;
	description?: string;
	icon?: string;
	columns_json?: string;
	is_default?: boolean;
	created_by?: string;
	created_at?: unknown;
	updated_at?: unknown;
}

interface RawTaskRecord {
	id: unknown;
	workspace_id?: string;
	board_id: string;
	column_id: string;
	position?: number;
	title: string;
	description?: string;
	priority?: string;
	due_date?: string;
	tags?: string[];
	assignee_id?: string;
	assignee_name?: string;
	checklist_json?: string;
	linked_page_path?: string;
	linked_note_id?: string;
	created_by?: string;
	created_at?: unknown;
	updated_at?: unknown;
}

function toTaskPriority(raw: string | undefined): TaskPriority {
	return TASK_PRIORITIES.includes(raw as TaskPriority) ? (raw as TaskPriority) : 'medium';
}

function mapRawToBoard(raw: RawBoardRecord): KanbanBoardRow {
	return {
		id: toIdString(raw.id),
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		title: raw.title,
		description: raw.description ?? '',
		icon: raw.icon || '📋',
		columns: parseKanbanColumns(raw.columns_json),
		isDefault: Boolean(raw.is_default),
		createdBy: raw.created_by || 'Local Author',
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
}

function mapRawToTask(raw: RawTaskRecord): KanbanTask {
	return {
		id: toIdString(raw.id),
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		boardId: raw.board_id,
		columnId: raw.column_id,
		position: Number(raw.position ?? 0),
		title: raw.title,
		description: raw.description ?? '',
		priority: toTaskPriority(raw.priority),
		dueDate: raw.due_date ?? '',
		tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
		assigneeId: raw.assignee_id ?? '',
		assigneeName: raw.assignee_name ?? '',
		checklist: parseTaskChecklist(raw.checklist_json),
		linkedPagePath: raw.linked_page_path ?? '',
		linkedNoteId: raw.linked_note_id ?? '',
		createdBy: raw.created_by || 'Local Author',
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
}

export async function listBoardRows(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardRow[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawBoardRecord[]]>(
		db,
		'SELECT * FROM kanban_board WHERE workspace_id = $ws ORDER BY is_default DESC, created_at ASC;',
		{ ws: workspaceId }
	);
	return (rows ?? []).map(mapRawToBoard);
}

export async function findBoardById(boardId: string): Promise<KanbanBoardRow | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawBoardRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('kanban_board', boardId)
	});
	const first = rows?.[0];
	return first ? mapRawToBoard(first) : null;
}

export async function insertBoard(input: {
	workspaceId: string;
	title: string;
	description: string;
	icon: string;
	columns: KanbanColumn[];
	isDefault: boolean;
	createdBy: string;
	now: string;
}): Promise<KanbanBoardRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawBoardRecord[]]>(
		db,
		`CREATE kanban_board SET
			workspace_id = $workspaceId,
			title = $title,
			description = $description,
			icon = $icon,
			columns_json = $columnsJson,
			is_default = $isDefault,
			created_by = $createdBy,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{
			workspaceId: input.workspaceId,
			title: input.title,
			description: input.description,
			icon: input.icon,
			columnsJson: JSON.stringify(input.columns),
			isDefault: input.isDefault,
			createdBy: input.createdBy,
			now: input.now
		}
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create Kanban board');
	return mapRawToBoard(created);
}

export async function updateBoardRecord(input: {
	id: string;
	title: string;
	description: string;
	icon: string;
	columns: KanbanColumn[];
	now: string;
}): Promise<KanbanBoardRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawBoardRecord[]]>(
		db,
		`UPDATE $id SET
			title = $title,
			description = $description,
			icon = $icon,
			columns_json = $columnsJson,
			updated_at = $now
		RETURN AFTER;`,
		{
			id: entityId('kanban_board', input.id),
			title: input.title,
			description: input.description,
			icon: input.icon,
			columnsJson: JSON.stringify(input.columns),
			now: input.now
		}
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Kanban board not found');
	return mapRawToBoard(updated);
}

export async function deleteBoardById(boardId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: entityId('kanban_board', boardId) });
}

export async function listTasksByBoard(boardId: string): Promise<KanbanTask[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawTaskRecord[]]>(
		db,
		'SELECT * FROM kanban_task WHERE board_id = $boardId ORDER BY position ASC, created_at ASC;',
		{ boardId }
	);
	return (rows ?? []).map(mapRawToTask);
}

export async function listTaskHeaders(workspaceId: string): Promise<KanbanTask[]> {
	const [rows] = await runQuery<[RawTaskRecord[]]>(
		await getDb(),
		'SELECT * OMIT description, checklist_json FROM kanban_task WHERE workspace_id = $ws;',
		{ ws: workspaceId }
	);
	return rows.map(mapRawToTask);
}

export async function listTasksByWorkspace(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawTaskRecord[]]>(
		db,
		'SELECT * FROM kanban_task WHERE workspace_id = $ws ORDER BY updated_at DESC;',
		{ ws: workspaceId }
	);
	return (rows ?? []).map(mapRawToTask);
}

export async function findTaskById(taskId: string): Promise<KanbanTask | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawTaskRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('kanban_task', taskId)
	});
	const first = rows?.[0];
	return first ? mapRawToTask(first) : null;
}

export async function insertTask(input: {
	workspaceId: string;
	boardId: string;
	columnId: string;
	position: number;
	title: string;
	description: string;
	priority: TaskPriority;
	dueDate: string;
	tags: string[];
	assigneeId: string;
	assigneeName: string;
	checklist: TaskChecklistItem[];
	linkedPagePath: string;
	linkedNoteId: string;
	createdBy: string;
	now: string;
}): Promise<KanbanTask> {
	const db = await getDb();
	const [rows] = await runQuery<[RawTaskRecord[]]>(
		db,
		`CREATE kanban_task SET
			workspace_id = $workspaceId,
			board_id = $boardId,
			column_id = $columnId,
			position = $position,
			title = $title,
			description = $description,
			priority = $priority,
			due_date = $dueDate,
			tags = $tags,
			assignee_id = $assigneeId,
			assignee_name = $assigneeName,
			checklist_json = $checklistJson,
			linked_page_path = $linkedPagePath,
			linked_note_id = $linkedNoteId,
			created_by = $createdBy,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{
			workspaceId: input.workspaceId,
			boardId: input.boardId,
			columnId: input.columnId,
			position: input.position,
			title: input.title,
			description: input.description,
			priority: input.priority,
			dueDate: input.dueDate,
			tags: input.tags,
			assigneeId: input.assigneeId,
			assigneeName: input.assigneeName,
			checklistJson: JSON.stringify(input.checklist),
			linkedPagePath: input.linkedPagePath,
			linkedNoteId: input.linkedNoteId,
			createdBy: input.createdBy,
			now: input.now
		}
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create Kanban task');
	return mapRawToTask(created);
}

export async function updateTaskRecord(input: {
	id: string;
	columnId: string;
	position: number;
	title: string;
	description: string;
	priority: TaskPriority;
	dueDate: string;
	tags: string[];
	assigneeId: string;
	assigneeName: string;
	checklist: TaskChecklistItem[];
	linkedPagePath: string;
	linkedNoteId: string;
	now: string;
}): Promise<KanbanTask> {
	const db = await getDb();
	const [rows] = await runQuery<[RawTaskRecord[]]>(
		db,
		`UPDATE $id SET
			column_id = $columnId,
			position = $position,
			title = $title,
			description = $description,
			priority = $priority,
			due_date = $dueDate,
			tags = $tags,
			assignee_id = $assigneeId,
			assignee_name = $assigneeName,
			checklist_json = $checklistJson,
			linked_page_path = $linkedPagePath,
			linked_note_id = $linkedNoteId,
			updated_at = $now
		RETURN AFTER;`,
		{
			id: entityId('kanban_task', input.id),
			columnId: input.columnId,
			position: input.position,
			title: input.title,
			description: input.description,
			priority: input.priority,
			dueDate: input.dueDate,
			tags: input.tags,
			assigneeId: input.assigneeId,
			assigneeName: input.assigneeName,
			checklistJson: JSON.stringify(input.checklist),
			linkedPagePath: input.linkedPagePath,
			linkedNoteId: input.linkedNoteId,
			now: input.now
		}
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Kanban task not found');
	return mapRawToTask(updated);
}

// One database round trip for a whole move, including normalization of both columns.
// Only the moved card should appear in recent activity.
export async function updateTaskPositions(
	updates: Array<{ id: string; columnId: string; position: number }>,
	movedId?: string
): Promise<void> {
	if (!updates.length) return;
	await runQuery(
		await getDb(),
		`BEGIN TRANSACTION;
		FOR $item IN $updates {
			UPDATE $item.record SET column_id = $item.columnId, position = $item.position,
				updated_at = IF $item.moved THEN $now ELSE updated_at END;
		};
		COMMIT TRANSACTION;`,
		{
			updates: updates.map(({ id, ...fields }) => ({
				...fields, record: entityId('kanban_task', id), moved: id === movedId
			})),
			now: new Date().toISOString()
		}
	);
}

export async function deleteTaskById(taskId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: entityId('kanban_task', taskId) });
}

export async function deleteTasksByBoard(boardId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE kanban_task WHERE board_id = $boardId;', { boardId });
}

export async function deleteKanbanByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(
		db,
		`DELETE kanban_task WHERE workspace_id = $ws;
		 DELETE kanban_board WHERE workspace_id = $ws;`,
		{ ws: workspaceId }
	);
}

interface RawTaskBm25Hit {
	id: unknown;
	title_score?: number;
	desc_score?: number;
}

export async function searchTasksFullTextBm25(
	rawQuery: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<Map<string, number>> {
	const cleaned = rawQuery.trim();
	const scoreMap = new Map<string, number>();
	if (cleaned.length < 2) return scoreMap;

	try {
		const db = await getDb();
		const [rows] = await runQuery<[RawTaskBm25Hit[]]>(
			db,
			`SELECT
				id,
				search::score(0) AS title_score,
				search::score(1) AS desc_score
			FROM kanban_task
			WHERE workspace_id = $ws
				AND (title @0@ $q OR description @1@ $q);`,
			{ ws: workspaceId, q: cleaned }
		);

		for (const row of rows ?? []) {
			const id = toIdString(row.id);
			const weighted =
				(Number(row.title_score) || 0) * 3.0 + (Number(row.desc_score) || 0) * 1.2;
			if (weighted > 0) {
				scoreMap.set(id, weighted);
			}
		}
	} catch {
		// Fall back cleanly to hybrid fuzzy scorer
	}

	return scoreMap;
}
