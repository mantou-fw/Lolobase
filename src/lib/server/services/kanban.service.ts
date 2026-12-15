import { serial } from '../db/serial.js';
import {
	computeTaskMoveUpdates,
	getTaskDueStatus,
	isDoneColumn
} from '../../domain/kanban/kanban-order.js';
import {
	DEFAULT_KANBAN_COLUMNS,
	normalizeKanbanColumns,
	updateTaskSchema,
	type CreateBoardInput,
	type CreateTaskInput,
	type MoveTaskInput,
	type UpdateBoardInput,
	type UpdateTaskInput
} from '../../domain/kanban/kanban.schema.js';
import type {
	KanbanBoardSummary,
	KanbanBoardWithTasks,
	KanbanTask
} from '../../domain/kanban/kanban.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	deleteBoardById,
	deleteTaskById,
	deleteTasksByBoard,
	findBoardById,
	findTaskById,
	insertBoard,
	insertTask,
	listBoardRows,
	listTasksByBoard,
	listTaskHeaders,
	updateBoardRecord,
	updateTaskPositions,
	updateTaskRecord,
	type KanbanBoardRow
} from '../repositories/kanban.repo.js';

function summarizeBoard(board: KanbanBoardRow, tasks: KanbanTask[]): KanbanBoardSummary {
	const doneColumnIds = new Set(
		board.columns.filter((col) => isDoneColumn(col)).map((col) => col.id)
	);
	let doneCount = 0;
	let overdueCount = 0;

	for (const task of tasks) {
		const isDone = doneColumnIds.has(task.columnId);
		if (isDone) {
			doneCount += 1;
		} else if (getTaskDueStatus(task.dueDate, false) === 'overdue') {
			overdueCount += 1;
		}
	}

	return {
		...board,
		taskCount: tasks.length,
		doneCount,
		overdueCount
	};
}

export async function ensureDefaultKanbanBoard(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	creatorName = 'System'
): Promise<KanbanBoardRow> {
	return serial('kanban:' + workspaceId, () => ensureBoard(workspaceId, creatorName));
}

async function ensureBoard(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	creatorName = 'System'
): Promise<KanbanBoardRow> {
	const existing = await listBoardRows(workspaceId);
	if (existing.length > 0) return existing[0];

	return insertBoard({
		workspaceId,
		title: 'Workspace Tasks',
		description: 'Track tasks, sprints, and knowledge-base follow-ups',
		icon: '📋',
		columns: DEFAULT_KANBAN_COLUMNS.map((col) => ({ ...col })),
		isDefault: true,
		createdBy: creatorName,
		now: new Date().toISOString()
	});
}

export async function listWorkspaceBoards(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardSummary[]> {
	let boards = await listBoardRows(workspaceId);
	if (boards.length === 0) {
		const created = await ensureDefaultKanbanBoard(workspaceId);
		boards = [created];
	}

	const allTasks = await listTaskHeaders(workspaceId);
	const tasksByBoard = new Map<string, KanbanTask[]>();
	for (const task of allTasks) {
		const bucket = tasksByBoard.get(task.boardId);
		if (bucket) {
			bucket.push(task);
		} else {
			tasksByBoard.set(task.boardId, [task]);
		}
	}

	return boards.map((board) => summarizeBoard(board, tasksByBoard.get(board.id) ?? []));
}

export async function getBoardWithTasks(
	boardId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardWithTasks | null> {
	const board = await findBoardById(boardId);
	if (!board || board.workspaceId !== workspaceId) return null;

	const tasks = await listTasksByBoard(board.id);
	return {
		board: summarizeBoard(board, tasks),
		tasks
	};
}

export async function createBoard(
	input: CreateBoardInput,
	creatorName: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardSummary> {
	const existing = await listBoardRows(workspaceId);
	const columns = normalizeKanbanColumns(
		input.columns && input.columns.length > 0
			? input.columns
			: DEFAULT_KANBAN_COLUMNS.map((c) => ({ ...c }))
	);

	const created = await insertBoard({
		workspaceId,
		title: input.title,
		description: input.description,
		icon: input.icon || '📋',
		columns,
		isDefault: existing.length === 0,
		createdBy: creatorName,
		now: new Date().toISOString()
	});

	return summarizeBoard(created, []);
}

export async function updateBoard(
	input: UpdateBoardInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardSummary> {
	return serial('kanban:' + workspaceId, () => updateBoardLocked(input, workspaceId));
}

async function updateBoardLocked(
	input: UpdateBoardInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardSummary> {
	const existing = await findBoardById(input.id);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found in active workspace');
	}

	const nextColumns = normalizeKanbanColumns(input.columns);
	const nextColumnIds = new Set(nextColumns.map((col) => col.id));
	const fallbackColumnId = nextColumns[0].id;
	const now = new Date().toISOString();

	if (existing.columns.some((col) => !nextColumnIds.has(col.id))) {
		const tasks = await listTasksByBoard(existing.id);
		let position = tasks.filter((t) => t.columnId === fallbackColumnId).length;
		await updateTaskPositions(tasks.filter((t) => !nextColumnIds.has(t.columnId))
			.map((t) => ({ id: t.id, columnId: fallbackColumnId, position: position++ })));
	}

	const updated = await updateBoardRecord({
		id: existing.id,
		title: input.title,
		description: input.description,
		icon: input.icon || existing.icon,
		columns: nextColumns,
		now
	});

	const tasks = await listTasksByBoard(updated.id);
	return summarizeBoard(updated, tasks);
}

export async function deleteBoard(
	boardId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	return serial('kanban:' + workspaceId, () => deleteBoardLocked(boardId, workspaceId));
}

async function deleteBoardLocked(
	boardId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	const existing = await findBoardById(boardId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found in active workspace');
	}

	const allBoards = await listBoardRows(workspaceId);
	if (allBoards.length <= 1) {
		throw new Error('A workspace must keep at least one Kanban board');
	}

	await deleteTasksByBoard(existing.id);
	await deleteBoardById(existing.id);
	return { deletedId: existing.id };
}

export async function createTask(
	input: CreateTaskInput,
	creatorName: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask> {
	return serial('kanban:' + workspaceId, () => createTaskLocked(input, creatorName, workspaceId));
}

async function createTaskLocked(
	input: CreateTaskInput,
	creatorName: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask> {
	const board = await findBoardById(input.boardId);
	if (!board || board.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found in active workspace');
	}

	if (!board.columns.some((col) => col.id === input.columnId)) {
		throw new Error('Column does not exist on this board');
	}
	const targetColumnId = input.columnId;

	const existingTasks = await listTasksByBoard(board.id);
	const columnCount = existingTasks.filter((task) => task.columnId === targetColumnId).length;

	return insertTask({
		workspaceId,
		boardId: board.id,
		columnId: targetColumnId,
		position: columnCount,
		title: input.title,
		description: input.description,
		priority: input.priority,
		dueDate: input.dueDate,
		tags: input.tags,
		assigneeId: input.assigneeId,
		assigneeName: input.assigneeName,
		checklist: input.checklist,
		linkedPagePath: input.linkedPagePath,
		linkedNoteId: input.linkedNoteId,
		createdBy: creatorName,
		now: new Date().toISOString()
	});
}

export function patchTask(id: string, fields: Record<string, unknown>, workspaceId: string) {
	return serial('kanban:' + workspaceId, async () => {
		const existing = await findTaskById(id);
		if (!existing || existing.workspaceId !== workspaceId) throw new Error('Task not found');
		const parsed = updateTaskSchema.safeParse({ ...existing, ...fields, id });
		if (!parsed.success) throw new Error(parsed.error.issues[0].message);
		return updateTaskLocked(parsed.data, workspaceId);
	});
}

export async function updateTask(
	input: UpdateTaskInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask> {
	return serial('kanban:' + workspaceId, () => updateTaskLocked(input, workspaceId));
}

async function updateTaskLocked(
	input: UpdateTaskInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask> {
	const existing = await findTaskById(input.id);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban task not found in active workspace');
	}

	const board = await findBoardById(existing.boardId);
	if (!board || board.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found');
	}

	let nextColumnId = existing.columnId;
	let nextPosition = existing.position;

	if (input.columnId && input.columnId !== existing.columnId) {
		if (!board.columns.some((col) => col.id === input.columnId)) {
			throw new Error(`Column "${input.columnId}" does not exist on this board`);
		}
		const boardTasks = await listTasksByBoard(board.id);
		nextColumnId = input.columnId;
		const updates = computeTaskMoveUpdates(boardTasks, existing.id, input.columnId, boardTasks.length);
		nextPosition = updates.find((u) => u.id === existing.id)!.position;
		await updateTaskPositions(updates.filter((u) => u.id !== existing.id));
	}

	return updateTaskRecord({
		id: existing.id,
		columnId: nextColumnId,
		position: nextPosition,
		title: input.title,
		description: input.description,
		priority: input.priority,
		dueDate: input.dueDate,
		tags: input.tags,
		assigneeId: input.assigneeId,
		assigneeName: input.assigneeName,
		checklist: input.checklist,
		linkedPagePath: input.linkedPagePath,
		linkedNoteId: input.linkedNoteId,
		now: new Date().toISOString()
	});
}

export async function moveTask(
	input: MoveTaskInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardWithTasks> {
	return serial('kanban:' + workspaceId, () => moveTaskLocked(input, workspaceId));
}

async function moveTaskLocked(
	input: MoveTaskInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardWithTasks> {
	const existing = await findTaskById(input.id);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban task not found in active workspace');
	}

	const board = await findBoardById(existing.boardId);
	if (!board || board.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found');
	}

	if (!board.columns.some((col) => col.id === input.targetColumnId)) {
		throw new Error(`Column "${input.targetColumnId}" does not exist on this board`);
	}

	const boardTasks = await listTasksByBoard(board.id);
	const updates = computeTaskMoveUpdates(
		boardTasks,
		existing.id,
		input.targetColumnId,
		input.targetIndex
	);
	await updateTaskPositions(updates, existing.id);

	const refreshedTasks = await listTasksByBoard(board.id);
	return {
		board: summarizeBoard(board, refreshedTasks),
		tasks: refreshedTasks
	};
}

export async function deleteTask(
	taskId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string; boardId: string }> {
	return serial('kanban:' + workspaceId, () => deleteTaskLocked(taskId, workspaceId));
}

async function deleteTaskLocked(
	taskId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string; boardId: string }> {
	const existing = await findTaskById(taskId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban task not found in active workspace');
	}

	await deleteTaskById(existing.id);

	// Re-normalize remaining tasks in the column
	const remaining = (await listTasksByBoard(existing.boardId)).filter(
		(t) => t.columnId === existing.columnId
	);
	await updateTaskPositions(remaining.flatMap((task, position) =>
		task.position === position ? [] : [{ id: task.id, columnId: existing.columnId, position }]
	));

	return { deletedId: existing.id, boardId: existing.boardId };
}
