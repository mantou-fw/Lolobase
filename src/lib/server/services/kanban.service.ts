import {
	computeTaskMoveUpdates,
	getTaskDueStatus,
	isDoneColumn
} from '../../domain/kanban/kanban-order.js';
import {
	DEFAULT_KANBAN_COLUMNS,
	normalizeKanbanColumns,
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
	listTasksByWorkspace,
	reassignTasksFromColumn,
	updateBoardRecord,
	updateTaskPosition,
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

	const allTasks = await listTasksByWorkspace(workspaceId);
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
	const existing = await findBoardById(input.id);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found in active workspace');
	}

	const nextColumns = normalizeKanbanColumns(input.columns);
	const nextColumnIds = new Set(nextColumns.map((col) => col.id));
	const fallbackColumnId = nextColumns[0].id;
	const now = new Date().toISOString();

	for (const prevCol of existing.columns) {
		if (!nextColumnIds.has(prevCol.id)) {
			await reassignTasksFromColumn(existing.id, prevCol.id, fallbackColumnId, now);
		}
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
	const board = await findBoardById(input.boardId);
	if (!board || board.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found in active workspace');
	}

	const columnExists = board.columns.some((col) => col.id === input.columnId);
	const targetColumnId = columnExists ? input.columnId : board.columns[0].id;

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

export async function updateTask(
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
		nextPosition = boardTasks.filter((t) => t.columnId === nextColumnId).length;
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
	const now = new Date().toISOString();

	for (const update of updates) {
		await updateTaskPosition(update.id, update.columnId, update.position, now);
	}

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
	const existing = await findTaskById(taskId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban task not found in active workspace');
	}

	await deleteTaskById(existing.id);

	// Re-normalize remaining tasks in the column
	const remaining = (await listTasksByBoard(existing.boardId)).filter(
		(t) => t.columnId === existing.columnId
	);
	const now = new Date().toISOString();
	for (let i = 0; i < remaining.length; i += 1) {
		if (remaining[i].position !== i) {
			await updateTaskPosition(remaining[i].id, existing.columnId, i, now);
		}
	}

	return { deletedId: existing.id, boardId: existing.boardId };
}
