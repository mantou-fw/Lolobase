import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { parseTaskChecklist } from '../../domain/kanban/kanban.schema.js';
import {
	KANBAN_COLUMN_COLORS,
	TASK_PRIORITIES,
	type KanbanBoardSummary,
	type KanbanColumn,
	type KanbanColumnColor,
	type KanbanTask,
	type TaskChecklistItem,
	type TaskPriority
} from '../../domain/kanban/kanban.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { withTx } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import {
	kanbanBoards,
	kanbanColumns,
	kanbanTasks,
	notes,
	pages,
	type KanbanBoardRow as KanbanBoardTableRow,
	type KanbanColumnRow as KanbanColumnTableRow,
	type KanbanTaskRow as KanbanTaskTableRow
} from '../db/schema.js';
import {
	findWorkspaceScope,
	openWorkspaceScope,
	type WorkspaceExecutor
} from './workspace-scope.js';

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

const POSITION_STEP = 1000;
const MIN_POSITION_GAP = 1e-6;

function toNullableUuid(value: string | null | undefined): string | null {
	return value && isValidUuid(value) ? value : null;
}

function toTaskPriority(raw: string | undefined): TaskPriority {
	return TASK_PRIORITIES.includes(raw as TaskPriority) ? (raw as TaskPriority) : 'medium';
}

function toColumnColor(raw: string | undefined): KanbanColumnColor {
	return KANBAN_COLUMN_COLORS.includes(raw as KanbanColumnColor)
		? (raw as KanbanColumnColor)
		: 'sky';
}

function roundPosition(value: number): number {
	const clamped = Number.isFinite(value) ? value : 0;
	return Math.round(clamped * 1_000_000_000_000) / 1_000_000_000_000;
}

function mapColumnRow(row: KanbanColumnTableRow): KanbanColumn {
	return {
		id: row.key,
		title: row.title,
		color: toColumnColor(row.color),
		wipLimit: Number(row.wipLimit ?? 0),
		position: Number(row.position ?? 0)
	};
}

function mapBoardRow(
	row: KanbanBoardTableRow,
	columns: KanbanColumn[],
	workspaceSlug: string
): KanbanBoardRow {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		title: row.title,
		description: row.description ?? '',
		icon: row.icon || '📋',
		columns,
		isDefault: Boolean(row.isDefault),
		createdBy: row.createdByName || 'Local Author',
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	};
}

interface JoinedTaskRow {
	task: KanbanTaskTableRow;
	columnKey: string;
	linkedPagePath: string | null;
}

function mapJoinedTaskRow(row: JoinedTaskRow, workspaceSlug: string): KanbanTask {
	const { task } = row;
	return {
		id: task.id,
		workspaceId: workspaceSlug,
		boardId: task.boardId,
		columnId: row.columnKey,
		position: Number(task.position ?? 0),
		title: task.title,
		description: task.description ?? '',
		priority: toTaskPriority(task.priority),
		dueDate: task.dueDate ?? '',
		tags: Array.isArray(task.tags) ? task.tags.filter((t): t is string => typeof t === 'string') : [],
		assigneeId: task.assigneeId ?? '',
		assigneeName: task.assigneeName ?? '',
		checklist: parseTaskChecklist(JSON.stringify(task.checklist ?? [])),
		linkedPagePath: row.linkedPagePath ?? '',
		linkedNoteId: task.linkedNoteId ?? '',
		createdBy: task.createdByName || 'Local Author',
		createdAt: task.createdAt.toISOString(),
		updatedAt: task.updatedAt.toISOString()
	};
}

async function hydrateBoards(
	executor: WorkspaceExecutor,
	rows: KanbanBoardTableRow[],
	wsUuid: string,
	workspaceSlug: string
): Promise<KanbanBoardRow[]> {
	if (rows.length === 0) return [];
	const boardIds = rows.map((row) => row.id);
	const columnRows = await executor
		.select()
		.from(kanbanColumns)
		.where(
			and(
				eq(kanbanColumns.workspaceId, wsUuid),
				inArray(kanbanColumns.boardId, boardIds)
			)
		)
		.orderBy(asc(kanbanColumns.position), asc(kanbanColumns.createdAt));
	const columnsByBoard = new Map<string, KanbanColumn[]>();
	for (const column of columnRows) {
		const bucket = columnsByBoard.get(column.boardId) ?? [];
		bucket.push(mapColumnRow(column));
		columnsByBoard.set(column.boardId, bucket);
	}
	return rows.map((row) => mapBoardRow(row, columnsByBoard.get(row.id) ?? [], workspaceSlug));
}

function selectTaskRows(
	executor: WorkspaceExecutor,
	wsUuid: string,
	extra?: SQL
) {
	const query = executor
		.select({
			task: kanbanTasks,
			columnKey: kanbanColumns.key,
			linkedPagePath: pages.slug
		})
		.from(kanbanTasks)
		.innerJoin(
			kanbanColumns,
			and(eq(kanbanTasks.columnId, kanbanColumns.id), eq(kanbanColumns.workspaceId, wsUuid))
		)
		.leftJoin(
			pages,
			and(eq(kanbanTasks.linkedPageId, pages.id), eq(pages.workspaceId, wsUuid))
		)
		.where(and(eq(kanbanTasks.workspaceId, wsUuid), extra));
	return query;
}

async function lockBoardForMutation(
	executor: WorkspaceExecutor,
	wsUuid: string,
	boardId: string
): Promise<boolean> {
	const [row] = await executor
		.select({ id: kanbanBoards.id })
		.from(kanbanBoards)
		.where(and(eq(kanbanBoards.workspaceId, wsUuid), eq(kanbanBoards.id, boardId)))
		.limit(1)
		.for('update');
	return Boolean(row);
}

async function resolveBoardRow(
	executor: WorkspaceExecutor,
	wsUuid: string,
	boardId: string
): Promise<KanbanBoardTableRow | null> {
	if (!isValidUuid(boardId)) return null;
	const [row] = await executor
		.select()
		.from(kanbanBoards)
		.where(and(eq(kanbanBoards.workspaceId, wsUuid), eq(kanbanBoards.id, boardId)))
		.limit(1);
	return row ?? null;
}

async function resolveColumnRow(
	executor: WorkspaceExecutor,
	wsUuid: string,
	boardId: string,
	columnKey: string
): Promise<KanbanColumnTableRow | null> {
	const [row] = await executor
		.select()
		.from(kanbanColumns)
		.where(
			and(
				eq(kanbanColumns.workspaceId, wsUuid),
				eq(kanbanColumns.boardId, boardId),
				eq(kanbanColumns.key, columnKey)
			)
		)
		.limit(1);
	return row ?? null;
}

async function resolveLinkedPageId(
	executor: WorkspaceExecutor,
	wsUuid: string,
	linkedPagePath: string
): Promise<string | null> {
	if (!linkedPagePath) return null;
	const [page] = await executor
		.select({ id: pages.id })
		.from(pages)
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.slug, linkedPagePath)))
		.limit(1);
	return page?.id ?? null;
}

async function resolveLinkedNoteId(
	executor: WorkspaceExecutor,
	wsUuid: string,
	linkedNoteId: string
): Promise<string | null> {
	if (!isValidUuid(linkedNoteId)) return null;
	const [note] = await executor
		.select({ id: notes.id })
		.from(notes)
		.where(and(eq(notes.workspaceId, wsUuid), eq(notes.id, linkedNoteId)))
		.limit(1);
	return note?.id ?? null;
}

export async function listBoardRows(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardRow[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(kanbanBoards)
		.where(eq(kanbanBoards.workspaceId, wsUuid))
		.orderBy(desc(kanbanBoards.isDefault), asc(kanbanBoards.createdAt));
	return hydrateBoards(db, rows, wsUuid, workspaceId);
}

export async function findBoardById(
	boardId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardRow | null> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const row = await resolveBoardRow(db, wsUuid, boardId);
	if (!row) return null;
	const [hydrated] = await hydrateBoards(db, [row], wsUuid, workspaceId);
	return hydrated ?? null;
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
	const { db: scopeDb, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	void scopeDb;
	const now = new Date(input.now);
	const boardId = await withTx(async (tx) => {
		const [created] = await tx
			.insert(kanbanBoards)
			.values({
				workspaceId: wsUuid,
				title: input.title,
				description: input.description,
				icon: input.icon || '📋',
				isDefault: input.isDefault,
				createdBy: null,
				createdByName: input.createdBy || 'Local Author',
				createdAt: now,
				updatedAt: now
			})
			.returning({ id: kanbanBoards.id });
		if (!created) throw new Error('Failed to create Kanban board');
		if (input.columns.length > 0) {
			await tx.insert(kanbanColumns).values(
				input.columns.map((column, index) => ({
					workspaceId: wsUuid,
					boardId: created.id,
					key: column.id,
					title: column.title,
					color: toColumnColor(column.color),
					wipLimit: column.wipLimit,
					position: column.position ?? index,
					createdAt: now,
					updatedAt: now
				}))
			);
		}
		return created.id;
	});
	const board = await findBoardById(boardId, input.workspaceId);
	if (!board) throw new Error('Failed to create Kanban board');
	return board;
}

export async function updateBoardRecord(
	input: {
		id: string;
		title: string;
		description: string;
		icon: string;
		columns: KanbanColumn[];
		now: string;
	},
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardRow> {
	if (!isValidUuid(input.id)) throw new Error('Kanban board not found');
	if (input.columns.length === 0) throw new Error('Kanban board must keep at least one column');
	const { workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const now = new Date(input.now);

	await withTx(async (tx) => {
		const board = await resolveBoardRow(tx, wsUuid, input.id);
		if (!board) throw new Error('Kanban board not found');
		await lockBoardForMutation(tx, wsUuid, board.id);

		const existingColumns = await tx
			.select()
			.from(kanbanColumns)
			.where(
				and(eq(kanbanColumns.workspaceId, wsUuid), eq(kanbanColumns.boardId, board.id))
			);
		const existingByKey = new Map(existingColumns.map((column) => [column.key, column]));

		for (const [index, column] of input.columns.entries()) {
			const existing = existingByKey.get(column.id);
			const values = {
				title: column.title,
				color: toColumnColor(column.color),
				wipLimit: column.wipLimit,
				position: column.position ?? index,
				updatedAt: now
			};
			if (existing) {
				await tx
					.update(kanbanColumns)
					.set(values)
					.where(
						and(
							eq(kanbanColumns.workspaceId, wsUuid),
							eq(kanbanColumns.id, existing.id)
						)
					);
			} else {
				await tx.insert(kanbanColumns).values({
					workspaceId: wsUuid,
					boardId: board.id,
					key: column.id,
					createdAt: now,
					...values
				});
			}
		}

		const nextKeys = new Set(input.columns.map((column) => column.id));
		const afterColumns = await tx
			.select()
			.from(kanbanColumns)
			.where(
				and(eq(kanbanColumns.workspaceId, wsUuid), eq(kanbanColumns.boardId, board.id))
			);
		const fallbackColumn = afterColumns.find((column) => column.key === input.columns[0].id);
		const removedColumns = afterColumns.filter((column) => !nextKeys.has(column.key));
		if (removedColumns.length > 0 && !fallbackColumn) {
			throw new Error('Kanban board must keep at least one column');
		}

		for (const removed of removedColumns) {
			const removedTasks = await tx
				.select({ id: kanbanTasks.id })
				.from(kanbanTasks)
				.where(
					and(
						eq(kanbanTasks.workspaceId, wsUuid),
						eq(kanbanTasks.boardId, board.id),
						eq(kanbanTasks.columnId, removed.id)
					)
				)
				.orderBy(asc(kanbanTasks.position), asc(kanbanTasks.id));
			if (removedTasks.length > 0 && fallbackColumn) {
				const [maxRow] = await tx
					.select({
						max: sql<number>`coalesce(max(${kanbanTasks.position}), 0)::float8`
					})
					.from(kanbanTasks)
					.where(
						and(
							eq(kanbanTasks.workspaceId, wsUuid),
							eq(kanbanTasks.boardId, board.id),
							eq(kanbanTasks.columnId, fallbackColumn.id)
						)
					);
				const base = Number(maxRow?.max ?? 0);
				let nextPosition = base;
				for (const task of removedTasks) {
					nextPosition += POSITION_STEP;
					await tx
						.update(kanbanTasks)
						.set({
							columnId: fallbackColumn.id,
							position: roundPosition(nextPosition),
							updatedAt: now
						})
						.where(
							and(
								eq(kanbanTasks.workspaceId, wsUuid),
								eq(kanbanTasks.id, task.id)
							)
						);
				}
			}
			await tx
				.delete(kanbanColumns)
				.where(
					and(
						eq(kanbanColumns.workspaceId, wsUuid),
						eq(kanbanColumns.id, removed.id)
					)
				);
		}

		const [updated] = await tx
			.update(kanbanBoards)
			.set({
				title: input.title,
				description: input.description,
				icon: input.icon,
				updatedAt: now
			})
			.where(and(eq(kanbanBoards.workspaceId, wsUuid), eq(kanbanBoards.id, board.id)))
			.returning({ id: kanbanBoards.id });
		if (!updated) throw new Error('Kanban board not found');
	});

	const board = await findBoardById(input.id, workspaceId);
	if (!board) throw new Error('Kanban board not found');
	return board;
}

export async function deleteBoardById(
	boardId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(boardId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(kanbanBoards)
		.where(and(eq(kanbanBoards.workspaceId, wsUuid), eq(kanbanBoards.id, boardId)));
}

export async function listTasksByBoard(
	boardId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask[]> {
	if (!isValidUuid(boardId)) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await selectTaskRows(
		db,
		wsUuid,
		and(eq(kanbanTasks.boardId, boardId), eq(kanbanTasks.workspaceId, wsUuid))
	);
	return rows
		.map((row) => mapJoinedTaskRow(row, workspaceId))
		.sort(
			(a, b) =>
				a.position - b.position ||
				a.createdAt.localeCompare(b.createdAt) ||
				a.id.localeCompare(b.id)
		);
}

export async function listTasksByWorkspace(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await selectTaskRows(db, wsUuid, eq(kanbanTasks.workspaceId, wsUuid));
	return rows
		.map((row) => mapJoinedTaskRow(row, workspaceId))
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function findTaskById(
	taskId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask | null> {
	if (!isValidUuid(taskId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const rows = await selectTaskRows(
		db,
		wsUuid,
		and(eq(kanbanTasks.id, taskId), eq(kanbanTasks.workspaceId, wsUuid))
	).limit(1);
	const row = rows[0];
	return row ? mapJoinedTaskRow(row, workspaceId) : null;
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
	const { workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	const now = new Date(input.now);
	return await withTx(async (tx) => {
		const board = await resolveBoardRow(tx, wsUuid, input.boardId);
		if (!board) throw new Error('Failed to create Kanban task: board not found');
		// Serialize concurrent task creation with moves/rebalances on this board.
		await lockBoardForMutation(tx, wsUuid, board.id);
		const column = await resolveColumnRow(tx, wsUuid, board.id, input.columnId);
		if (!column) throw new Error(`Column "${input.columnId}" does not exist on this board`);
		const linkedPageId = await resolveLinkedPageId(tx, wsUuid, input.linkedPagePath);
		const linkedNoteId = await resolveLinkedNoteId(tx, wsUuid, input.linkedNoteId);
		const existing = await tx
			.select({ position: kanbanTasks.position })
			.from(kanbanTasks)
			.where(
				and(
					eq(kanbanTasks.workspaceId, wsUuid),
					eq(kanbanTasks.boardId, board.id),
					eq(kanbanTasks.columnId, column.id)
				)
			);
		let position = roundPosition(Number(input.position) || 0);
		if (existing.some((row) => Math.abs(Number(row.position) - position) < 1e-9)) {
			// Caller computed a stale position under concurrency; allocate the next slot.
			const maxPosition = existing.reduce(
				(max, row) => Math.max(max, Number(row.position)),
				0
			);
			position = roundPosition(maxPosition + POSITION_STEP);
		}
		const [created] = await tx
			.insert(kanbanTasks)
			.values({
				workspaceId: wsUuid,
				boardId: board.id,
				columnId: column.id,
				position,
				title: input.title,
				description: input.description,
				priority: toTaskPriority(input.priority),
				dueDate: input.dueDate || null,
				tags: [...new Set(input.tags)],
				assigneeId: toNullableUuid(input.assigneeId),
				assigneeName: input.assigneeName,
				checklist: input.checklist,
				linkedPageId,
				linkedNoteId,
				createdBy: null,
				createdByName: input.createdBy || 'Local Author',
				createdAt: now,
				updatedAt: now
			})
			.returning({ id: kanbanTasks.id });
		if (!created) throw new Error('Failed to create Kanban task');
		const rows = await selectTaskRows(
			tx,
			wsUuid,
			and(eq(kanbanTasks.id, created.id), eq(kanbanTasks.workspaceId, wsUuid))
		).limit(1);
		const row = rows[0];
		if (!row) throw new Error('Failed to create Kanban task');
		return mapJoinedTaskRow(row, input.workspaceId);
	});
}

export async function updateTaskRecord(
	input: {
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
	},
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask> {
	if (!isValidUuid(input.id)) throw new Error('Kanban task not found');
	const { workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const now = new Date(input.now);
	await withTx(async (tx) => {
		const [existing] = await tx
			.select()
			.from(kanbanTasks)
			.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, input.id)))
			.limit(1);
		if (!existing) throw new Error('Kanban task not found');
		await lockBoardForMutation(tx, wsUuid, existing.boardId);
		const column = await resolveColumnRow(tx, wsUuid, existing.boardId, input.columnId);
		if (!column) throw new Error(`Column "${input.columnId}" does not exist on this board`);
		const linkedPageId = await resolveLinkedPageId(tx, wsUuid, input.linkedPagePath);
		const linkedNoteId = await resolveLinkedNoteId(tx, wsUuid, input.linkedNoteId);
		await tx
			.update(kanbanTasks)
			.set({
				columnId: column.id,
				position: roundPosition(Number(input.position) || 0),
				title: input.title,
				description: input.description,
				priority: toTaskPriority(input.priority),
				dueDate: input.dueDate || null,
				tags: [...new Set(input.tags)],
				assigneeId: toNullableUuid(input.assigneeId),
				assigneeName: input.assigneeName,
				checklist: input.checklist,
				linkedPageId,
				linkedNoteId,
				updatedAt: now
			})
			.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, input.id)));
	});
	const task = await findTaskById(input.id, workspaceId);
	if (!task) throw new Error('Kanban task not found');
	return task;
}

export async function updateTaskPosition(
	taskId: string,
	columnId: string,
	position: number,
	now: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(taskId)) return;
	const { workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	await withTx(async (tx) => {
		const [task] = await tx
			.select()
			.from(kanbanTasks)
			.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, taskId)))
			.limit(1);
		if (!task) return;
		await lockBoardForMutation(tx, wsUuid, task.boardId);
		const column = await resolveColumnRow(tx, wsUuid, task.boardId, columnId);
		if (!column) throw new Error(`Column "${columnId}" does not exist on this board`);
		await tx
			.update(kanbanTasks)
			.set({
				columnId: column.id,
				position: roundPosition(position),
				updatedAt: new Date(now)
			})
			.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, taskId)));
	});
}

function computeFractionalPosition(otherPositions: number[], index: number): number | null {
	const prev = index > 0 ? otherPositions[index - 1] : undefined;
	const next = index < otherPositions.length ? otherPositions[index] : undefined;
	if (prev === undefined && next === undefined) return 0;
	if (prev === undefined) {
		const candidate = next! > POSITION_STEP ? next! - POSITION_STEP : next! / 2;
		if (candidate >= 0 && next! - candidate >= MIN_POSITION_GAP) {
			return roundPosition(candidate);
		}
		return null;
	}
	if (next === undefined) {
		return roundPosition(prev + POSITION_STEP);
	}
	const gap = next - prev;
	if (gap >= MIN_POSITION_GAP * 2) {
		return roundPosition(prev + gap / 2);
	}
	return null;
}

async function rebalanceColumnTx(
	tx: Parameters<Parameters<typeof withTx>[0]>[0],
	wsUuid: string,
	boardId: string,
	columnId: string,
	excludeTaskId?: string
): Promise<{ id: string; position: number }[]> {
	const rows = await tx
		.select({ id: kanbanTasks.id, position: kanbanTasks.position })
		.from(kanbanTasks)
		.where(
			and(
				eq(kanbanTasks.workspaceId, wsUuid),
				eq(kanbanTasks.boardId, boardId),
				eq(kanbanTasks.columnId, columnId),
				excludeTaskId ? sql`${kanbanTasks.id} <> ${excludeTaskId}` : undefined
			)
		);
	const ordered = rows
		.map((row) => ({ id: row.id, position: Number(row.position) }))
		.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
	const now = new Date();
	// Two-phase renumbering avoids transient unique (column_id, position) collisions.
	for (let i = 0; i < ordered.length; i += 1) {
		const temporary = -roundPosition((i + 1) * POSITION_STEP);
		await tx
			.update(kanbanTasks)
			.set({ position: temporary, updatedAt: now })
			.where(
				and(
					eq(kanbanTasks.workspaceId, wsUuid),
					eq(kanbanTasks.id, ordered[i].id)
				)
			);
	}
	for (let i = 0; i < ordered.length; i += 1) {
		const nextPosition = roundPosition((i + 1) * POSITION_STEP);
		ordered[i].position = nextPosition;
		await tx
			.update(kanbanTasks)
			.set({ position: nextPosition, updatedAt: now })
			.where(
				and(
					eq(kanbanTasks.workspaceId, wsUuid),
					eq(kanbanTasks.id, ordered[i].id)
				)
			);
	}
	return ordered;
}

/**
 * Atomically moves a task to a fractional position between its neighbours.
 * Only the moving task (and, during precision exhaustion, its target column)
 * is updated. When the gap between neighbours drops below MIN_POSITION_GAP,
 * the target column is rebalanced to 1000-spaced positions inside the same
 * transaction and the move is retried.
 */
export async function moveTaskPosition(input: {
	taskId: string;
	targetColumnId: string;
	targetIndex: number;
	now: string;
	workspaceId?: string;
}): Promise<void> {
	if (!isValidUuid(input.taskId)) throw new Error('Kanban task not found');
	const { workspaceId: wsUuid } = await openWorkspaceScope(
		input.workspaceId ?? DEFAULT_WORKSPACE_SLUG
	);
	const now = new Date(input.now);

	await withTx(async (tx) => {
		const [initialTask] = await tx
			.select({ id: kanbanTasks.id, boardId: kanbanTasks.boardId })
			.from(kanbanTasks)
			.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, input.taskId)))
			.limit(1);
		if (!initialTask) throw new Error('Kanban task not found');
		// Board-level row lock serializes every move/rebalance on the same board.
		await lockBoardForMutation(tx, wsUuid, initialTask.boardId);
		const [task] = await tx
			.select()
			.from(kanbanTasks)
			.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, input.taskId)))
			.limit(1)
			.for('update');
		if (!task) throw new Error('Kanban task not found');

		const [targetColumn] = await tx
			.select()
			.from(kanbanColumns)
			.where(
				and(
					eq(kanbanColumns.workspaceId, wsUuid),
					eq(kanbanColumns.boardId, task.boardId),
					eq(kanbanColumns.key, input.targetColumnId)
				)
			)
			.limit(1)
			.for('update');
		if (!targetColumn) {
			throw new Error(`Column "${input.targetColumnId}" does not exist on this board`);
		}

		let others = (
			await tx
				.select({ id: kanbanTasks.id, position: kanbanTasks.position })
				.from(kanbanTasks)
				.where(
					and(
						eq(kanbanTasks.workspaceId, wsUuid),
						eq(kanbanTasks.boardId, task.boardId),
						eq(kanbanTasks.columnId, targetColumn.id),
						sql`${kanbanTasks.id} <> ${task.id}`
					)
				)
		)
			.map((row) => ({ id: row.id, position: Number(row.position) }))
			.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));

		const clampedIndex = Math.max(0, Math.min(Math.floor(input.targetIndex), others.length));
		let newPosition = computeFractionalPosition(
			others.map((item) => item.position),
			clampedIndex
		);
		if (newPosition === null) {
			// Precision exhausted: rebalance the target column excluding the moving task.
			others = await rebalanceColumnTx(tx, wsUuid, task.boardId, targetColumn.id, task.id);
			newPosition = computeFractionalPosition(
				others.map((item) => item.position),
				clampedIndex
			);
		}
		if (newPosition === null) {
			throw new Error('Unable to compute task position after rebalance');
		}

		await tx
			.update(kanbanTasks)
			.set({
				columnId: targetColumn.id,
				position: newPosition,
				updatedAt: now
			})
			.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, task.id)));
	});
}

export async function rebalanceColumnTasks(
	boardId: string,
	columnId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(boardId)) return;
	const { workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	await withTx(async (tx) => {
		const board = await resolveBoardRow(tx, wsUuid, boardId);
		if (!board) return;
		await lockBoardForMutation(tx, wsUuid, board.id);
		const column = await resolveColumnRow(tx, wsUuid, board.id, columnId);
		if (!column) return;
		await rebalanceColumnTx(tx, wsUuid, board.id, column.id);
	});
}

export async function reassignTasksFromColumn(
	boardId: string,
	fromColumnId: string,
	toColumnId: string,
	now: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(boardId)) return;
	const { workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const date = new Date(now);
	await withTx(async (tx) => {
		const board = await resolveBoardRow(tx, wsUuid, boardId);
		if (!board) return;
		await lockBoardForMutation(tx, wsUuid, board.id);
		const fromColumn = await resolveColumnRow(tx, wsUuid, board.id, fromColumnId);
		if (!fromColumn) return;
		const toColumn = await resolveColumnRow(tx, wsUuid, board.id, toColumnId);
		if (!toColumn) {
			throw new Error(`Column "${toColumnId}" does not exist on this board`);
		}
		const tasks = await tx
			.select({ id: kanbanTasks.id })
			.from(kanbanTasks)
			.where(
				and(
					eq(kanbanTasks.workspaceId, wsUuid),
					eq(kanbanTasks.boardId, board.id),
					eq(kanbanTasks.columnId, fromColumn.id)
				)
			)
			.orderBy(asc(kanbanTasks.position), asc(kanbanTasks.id));
		if (tasks.length === 0) return;
		const [maxRow] = await tx
			.select({ max: sql<number>`coalesce(max(${kanbanTasks.position}), 0)::float8` })
			.from(kanbanTasks)
			.where(
				and(
					eq(kanbanTasks.workspaceId, wsUuid),
					eq(kanbanTasks.boardId, board.id),
					eq(kanbanTasks.columnId, toColumn.id)
				)
			);
		let nextPosition = Number(maxRow?.max ?? 0);
		for (const task of tasks) {
			nextPosition += POSITION_STEP;
			await tx
				.update(kanbanTasks)
				.set({
					columnId: toColumn.id,
					position: roundPosition(nextPosition),
					updatedAt: date
				})
				.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, task.id)));
		}
	});
}

export async function deleteTaskById(
	taskId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(taskId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(kanbanTasks)
		.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.id, taskId)));
}

export async function deleteTasksByBoard(
	boardId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(boardId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(kanbanTasks)
		.where(and(eq(kanbanTasks.workspaceId, wsUuid), eq(kanbanTasks.boardId, boardId)));
}

export async function deleteKanbanByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(kanbanTasks).where(eq(kanbanTasks.workspaceId, wsUuid));
	await db.delete(kanbanBoards).where(eq(kanbanBoards.workspaceId, wsUuid));
}

export async function searchTasksFullTextBm25(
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
		const searchVector = sql`to_tsvector('simple', coalesce(${kanbanTasks.title}, '') || ' ' || coalesce(${kanbanTasks.description}, ''))`;
		const webTsQuery = sql`websearch_to_tsquery('simple', ${cleaned})`;
		const plainTsQuery = sql`plainto_tsquery('simple', ${cleaned})`;
		const rows = await db
			.select({
				id: kanbanTasks.id,
				score: sql<number>`(
					greatest(
						ts_rank(${searchVector}, ${webTsQuery}),
						ts_rank(${searchVector}, ${plainTsQuery})
					) * 20.0
					+ similarity(${kanbanTasks.title}, ${cleaned}) * 8.0
					+ similarity(${kanbanTasks.description}, ${cleaned}) * 3.0
					+ CASE WHEN ${kanbanTasks.title} ILIKE ${likePattern} THEN 6.0 ELSE 0.0 END
				)::float8`
			})
			.from(kanbanTasks)
			.where(
				and(
					eq(kanbanTasks.workspaceId, wsUuid),
					sql`(
						${searchVector} @@ ${webTsQuery}
						OR ${searchVector} @@ ${plainTsQuery}
						OR ${kanbanTasks.title} ILIKE ${likePattern}
						OR ${kanbanTasks.description} ILIKE ${likePattern}
						OR ${kanbanTasks.title} % ${cleaned}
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
