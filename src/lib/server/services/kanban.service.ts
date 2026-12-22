import { getTaskDueStatus, isDoneColumn } from '../../domain/kanban/kanban-order.js';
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
import { withTx } from '../db/client.js';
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
	moveTaskPosition,
	rebalanceColumnTasks,
	updateBoardRecord,
	updateTaskRecord,
	type KanbanBoardRow
} from '../repositories/kanban.repo.js';

const POSITION_STEP = 1000;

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
	const board = await findBoardById(boardId, workspaceId);
	if (!board || board.workspaceId !== workspaceId) return null;

	const tasks = await listTasksByBoard(board.id, workspaceId);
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
	const existing = await findBoardById(input.id, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found in active workspace');
	}

	const nextColumns = normalizeKanbanColumns(input.columns);
	const now = new Date().toISOString();

	// updateBoardRecord moves tasks out of removed columns and deletes them in one transaction.
	const updated = await updateBoardRecord(
		{
			id: existing.id,
			title: input.title,
			description: input.description,
			icon: input.icon || existing.icon,
			columns: nextColumns,
			now
		},
		workspaceId
	);

	const tasks = await listTasksByBoard(updated.id, workspaceId);
	return summarizeBoard(updated, tasks);
}

export async function deleteBoard(
	boardId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	const existing = await findBoardById(boardId, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found in active workspace');
	}

	const allBoards = await listBoardRows(workspaceId);
	if (allBoards.length <= 1) {
		throw new Error('A workspace must keep at least one Kanban board');
	}

	await deleteTasksByBoard(existing.id, workspaceId);
	await deleteBoardById(existing.id, workspaceId);
	return { deletedId: existing.id };
}

export async function createTask(
	input: CreateTaskInput,
	creatorName: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask> {
	// Wrapped in a transaction; insertTask takes the board row lock on the same
	// context and reallocates the position if a concurrent create won the slot.
	return await withTx(async () => {
		const board = await findBoardById(input.boardId, workspaceId);
		if (!board || board.workspaceId !== workspaceId) {
			throw new Error('Kanban board not found in active workspace');
		}

		const columnExists = board.columns.some((col) => col.id === input.columnId);
		const targetColumnId = columnExists ? input.columnId : board.columns[0].id;

		const existingTasks = await listTasksByBoard(board.id, workspaceId);
		const columnTasks = existingTasks.filter((task) => task.columnId === targetColumnId);
		const nextPosition =
			columnTasks.length === 0
				? POSITION_STEP
				: Math.max(...columnTasks.map((task) => task.position)) + POSITION_STEP;

		return insertTask({
			workspaceId,
			boardId: board.id,
			columnId: targetColumnId,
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
			createdBy: creatorName,
			now: new Date().toISOString()
		});
	});
}

export async function updateTask(
	input: UpdateTaskInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanTask> {
	const existing = await findTaskById(input.id, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban task not found in active workspace');
	}

	const board = await findBoardById(existing.boardId, workspaceId);
	if (!board || board.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found');
	}

	let nextColumnId = existing.columnId;
	let nextPosition = existing.position;

	if (input.columnId && input.columnId !== existing.columnId) {
		if (!board.columns.some((col) => col.id === input.columnId)) {
			throw new Error(`Column "${input.columnId}" does not exist on this board`);
		}
		const boardTasks = await listTasksByBoard(board.id, workspaceId);
		nextColumnId = input.columnId;
		const destTasks = boardTasks.filter((t) => t.columnId === nextColumnId);
		nextPosition =
			destTasks.length === 0
				? POSITION_STEP
				: Math.max(...destTasks.map((task) => task.position)) + POSITION_STEP;
	}

	return updateTaskRecord(
		{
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
		},
		workspaceId
	);
}

export async function moveTask(
	input: MoveTaskInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<KanbanBoardWithTasks> {
	const existing = await findTaskById(input.id, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban task not found in active workspace');
	}

	const board = await findBoardById(existing.boardId, workspaceId);
	if (!board || board.workspaceId !== workspaceId) {
		throw new Error('Kanban board not found');
	}

	if (!board.columns.some((col) => col.id === input.targetColumnId)) {
		throw new Error(`Column "${input.targetColumnId}" does not exist on this board`);
	}

	await moveTaskPosition({
		taskId: existing.id,
		targetColumnId: input.targetColumnId,
		targetIndex: input.targetIndex,
		now: new Date().toISOString(),
		workspaceId
	});
	const refreshedTasks = await listTasksByBoard(board.id, workspaceId);
	return {
		board: summarizeBoard(board, refreshedTasks),
		tasks: refreshedTasks
	};
}

export async function deleteTask(
	taskId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string; boardId: string }> {
	const existing = await findTaskById(taskId, workspaceId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Kanban task not found in active workspace');
	}

	await deleteTaskById(existing.id, workspaceId);
	await rebalanceColumnTasks(existing.boardId, existing.columnId, workspaceId);

	return { deletedId: existing.id, boardId: existing.boardId };
}
