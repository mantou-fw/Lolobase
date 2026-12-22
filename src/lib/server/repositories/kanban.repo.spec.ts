import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getPool, withTx } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { kanbanTasks } from '../db/schema.js';
import type { KanbanColumn } from '../../domain/kanban/kanban.types.js';
import { insertPage } from './page.repo.js';
import {
	deleteBoardById,
	deleteKanbanByWorkspace,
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
	searchTasksFullTextBm25,
	updateBoardRecord,
	updateTaskRecord
} from './kanban.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

const COLUMNS: KanbanColumn[] = [
	{ id: 'todo', title: 'To Do', color: 'sky', wipLimit: 0, position: 0 },
	{ id: 'doing', title: 'Doing', color: 'amber', wipLimit: 2, position: 1 },
	{ id: 'done', title: 'Done', color: 'emerald', wipLimit: 0, position: 2 }
];

describe.skipIf(!hasTestDatabaseUrl())('kanban.repo (PostgreSQL)', () => {
	const ws = 'p1-kanban';
	const other = 'p1-kanban-other';
	const now = new Date().toISOString();

	const createBoard = (title: string, columns: KanbanColumn[] = COLUMNS) =>
		insertBoard({
			workspaceId: ws,
			title,
			description: 'Board description',
			icon: '🚀',
			columns,
			isDefault: false,
			createdBy: 'Tester',
			now
		});

	const addTask = (
		boardId: string,
		columnId: string,
		title: string,
		position: number,
		extra: Partial<{
			linkedPagePath: string;
			linkedNoteId: string;
			priority: 'low' | 'medium' | 'high' | 'urgent';
		}> = {}
	) =>
		insertTask({
			workspaceId: ws,
			boardId,
			columnId,
			position,
			title,
			description: `${title} description`,
			priority: extra.priority ?? 'medium',
			dueDate: '',
			tags: ['kanban'],
			assigneeId: '',
			assigneeName: '',
			checklist: [{ id: 'c1', text: 'Check item', done: false }],
			linkedPagePath: extra.linkedPagePath ?? '',
			linkedNoteId: extra.linkedNoteId ?? '',
			createdBy: 'Tester',
			now: new Date(Date.now() + Math.round(position * 1000)).toISOString()
		});

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: ws, name: 'P1 Kanban', description: '', icon: '🗂️', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		await insertWorkspace({
			slug: other, name: 'P1 Kanban Other', description: '', icon: '🗂️', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		await insertPage({
			workspaceId: ws, path: 'task-page', title: 'Task Page', description: '', icon: '',
			content: 'linked', tags: [], publishState: 'published', outboundTargets: [], now
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('supports board CRUD with normalized keyed columns and workspace isolation', async () => {
		const board = await createBoard('Engineering Sprint');
		expect(board.workspaceId).toBe(ws);
		expect(board.title).toBe('Engineering Sprint');
		expect(board.createdBy).toBe('Tester');
		expect(board.columns.map((column) => column.id)).toEqual(['todo', 'doing', 'done']);
		expect(board.columns.map((column) => column.title)).toEqual(['To Do', 'Doing', 'Done']);

		const dbColumns = await getPool().query<{ key: string; board_id: string }>(
			`SELECT key, board_id FROM kanban_columns WHERE board_id = $1 ORDER BY position`,
			[board.id]
		);
		expect(dbColumns.rows.map((row) => row.key)).toEqual(['todo', 'doing', 'done']);

		expect((await findBoardById(board.id, ws))?.title).toBe('Engineering Sprint');
		expect(await findBoardById(board.id, other)).toBeNull();
		expect(await findBoardById('not-a-uuid', ws)).toBeNull();
		expect((await listBoardRows(ws)).some((item) => item.id === board.id)).toBe(true);
		expect(await listBoardRows(other)).toEqual([]);

		await expect(
			updateBoardRecord(
				{
					id: board.id,
					title: 'Hijacked',
					description: '',
					icon: '❌',
					columns: COLUMNS,
					now
				},
				other
			)
		).rejects.toThrow(/Kanban board not found/);
		await deleteBoardById(board.id, other);
		expect(await findBoardById(board.id, ws)).not.toBeNull();

		await expect(
			insertBoard({
				workspaceId: ws,
				title: 'Duplicate Keys',
				description: '',
				icon: '🚀',
				columns: [COLUMNS[0], { ...COLUMNS[1], id: 'todo' }],
				isDefault: false,
				createdBy: 'Tester',
				now
			})
		).rejects.toThrow();
	});

	it('supports fractional task ordering, single-row moves, updates, and linked page mapping', async () => {
		const board = await createBoard('Task Ordering Board');
		const t1 = await addTask(board.id, 'todo', 'Task One', 1000, {
			linkedPagePath: 'task-page',
			priority: 'high'
		});
		const t2 = await addTask(board.id, 'todo', 'Task Two', 2000);
		const t3 = await addTask(board.id, 'todo', 'Task Three', 3000);
		const t4 = await addTask(board.id, 'doing', 'Task Four', 1000);

		expect(t1.workspaceId).toBe(ws);
		expect(t1.columnId).toBe('todo');
		expect(t1.position).toBe(1000);
		expect(t1.priority).toBe('high');
		expect(t1.linkedPagePath).toBe('task-page');
		expect(t1.createdBy).toBe('Tester');
		expect(t1.checklist).toHaveLength(1);
		expect(await findTaskById(t1.id, other)).toBeNull();
		expect(await listTasksByBoard(board.id, other)).toEqual([]);
		expect(await listTasksByWorkspace(other)).toEqual([]);

		// Move within column to index 0: only the moving task's fractional position changes.
		await moveTaskPosition({
			taskId: t3.id,
			targetColumnId: 'todo',
			targetIndex: 0,
			now: new Date().toISOString(),
			workspaceId: ws
		});
		let tasks = await listTasksByBoard(board.id, ws);
		const todoTasks = tasks.filter((task) => task.columnId === 'todo');
		expect(todoTasks.map((task) => task.id)).toEqual([t3.id, t1.id, t2.id]);
		expect(todoTasks.map((task) => task.position)).toEqual([500, 1000, 2000]);

		// Move across columns to index 0.
		await moveTaskPosition({
			taskId: t3.id,
			targetColumnId: 'doing',
			targetIndex: 0,
			now: new Date().toISOString(),
			workspaceId: ws
		});
		tasks = await listTasksByBoard(board.id, ws);
		const doingTasks = tasks.filter((task) => task.columnId === 'doing');
		expect(doingTasks.map((task) => task.id)).toEqual([t3.id, t4.id]);
		expect(doingTasks.map((task) => task.position)).toEqual([500, 1000]);
		expect(tasks.filter((task) => task.columnId === 'todo').map((task) => task.id)).toEqual([
			t1.id,
			t2.id
		]);

		// Append to target column (index beyond end).
		await moveTaskPosition({
			taskId: t1.id,
			targetColumnId: 'doing',
			targetIndex: 99,
			now: new Date().toISOString(),
			workspaceId: ws
		});
		tasks = await listTasksByBoard(board.id, ws);
		const doingAfter = tasks.filter((task) => task.columnId === 'doing');
		expect(doingAfter.map((task) => task.id)).toEqual([t3.id, t4.id, t1.id]);
		expect(doingAfter.map((task) => task.position)).toEqual([500, 1000, 2000]);

		const updated = await updateTaskRecord(
			{
				id: t2.id,
				columnId: 'doing',
				position: 3000,
				title: 'Task Two Updated',
				description: 'Updated description',
				priority: 'urgent',
				dueDate: '2026-12-31',
				tags: ['updated'],
				assigneeId: '',
				assigneeName: 'Alice',
				checklist: [],
				linkedPagePath: '',
				linkedNoteId: '',
				now: new Date().toISOString()
			},
			ws
		);
		expect(updated.title).toBe('Task Two Updated');
		expect(updated.columnId).toBe('doing');
		expect(updated.position).toBe(3000);
		expect(updated.priority).toBe('urgent');
		expect(updated.dueDate).toBe('2026-12-31');

		await expect(
			updateTaskRecord(
				{
					id: t2.id,
					columnId: 'todo',
					position: 1000,
					title: 'Hijacked',
					description: '',
					priority: 'low',
					dueDate: '',
					tags: [],
					assigneeId: '',
					assigneeName: '',
					checklist: [],
					linkedPagePath: '',
					linkedNoteId: '',
					now: new Date().toISOString()
				},
				other
			)
		).rejects.toThrow(/Kanban task not found/);
		await expect(
			insertTask({
				workspaceId: other,
				boardId: board.id,
				columnId: 'todo',
				position: 1000,
				title: 'Cross Tenant',
				description: '',
				priority: 'low',
				dueDate: '',
				tags: [],
				assigneeId: '',
				assigneeName: '',
				checklist: [],
				linkedPagePath: '',
				linkedNoteId: '',
				createdBy: 'Tester',
				now
			})
		).rejects.toThrow(/board not found/);
	});

	it('rebalances positions on precision exhaustion and rolls back kanban transactions', async () => {
		const board = await createBoard('Rebalance Board', [COLUMNS[0], COLUMNS[2]]);
		const a = await addTask(board.id, 'done', 'Tiny Gap A', 0.000001);
		const b = await addTask(board.id, 'done', 'Tiny Gap B', 0.000002);
		const c = await addTask(board.id, 'todo', 'Moving Into Gap', 1000);
		expect(a.position).toBe(0.000001);
		expect(b.position).toBe(0.000002);

		// Gap 1e-6 is below MIN_POSITION_GAP*2, so target column rebalances to 1000-spacing.
		await moveTaskPosition({
			taskId: c.id,
			targetColumnId: 'done',
			targetIndex: 1,
			now: new Date().toISOString(),
			workspaceId: ws
		});
		const doneTasks = (await listTasksByBoard(board.id, ws)).filter(
			(task) => task.columnId === 'done'
		);
		expect(doneTasks.map((task) => task.id)).toEqual([a.id, c.id, b.id]);
		expect(doneTasks.map((task) => task.position)).toEqual([1000, 1500, 2000]);

		const beforeRollback = await findTaskById(a.id, ws);
		await expect(
			withTx(async (tx) => {
				await tx
					.update(kanbanTasks)
					.set({ position: 999999 })
					.where(eq(kanbanTasks.id, a.id));
				throw new Error('forced kanban rollback');
			})
		).rejects.toThrow('forced kanban rollback');
		expect((await findTaskById(a.id, ws))?.position).toBe(beforeRollback?.position);
		expect((await findTaskById(c.id, ws))?.position).toBe(1500);

		// A failed move to an invalid column must not mutate any task.
		const snapshot = await listTasksByBoard(board.id, ws);
		await expect(
			moveTaskPosition({
				taskId: c.id,
				targetColumnId: 'missing-column',
				targetIndex: 0,
				now: new Date().toISOString(),
				workspaceId: ws
			})
		).rejects.toThrow(/does not exist on this board/);
		expect(
			(await listTasksByBoard(board.id, ws)).map((task) => ({
				id: task.id,
				columnId: task.columnId,
				position: task.position
			}))
		).toEqual(
			snapshot.map((task) => ({
				id: task.id,
				columnId: task.columnId,
				position: task.position
			}))
		);
	});

	it('reassigns tasks atomically when columns are removed, searches tasks, and deletes scoped', async () => {
		const board = await createBoard('Column Migration Board');
		const todoTask = await addTask(board.id, 'todo', 'Keep In Todo Searchable', 1000);
		const doingTask = await addTask(board.id, 'doing', 'Moves When Doing Removed', 1000);
		const doneTask = await addTask(board.id, 'done', 'Another Done Task', 1000);

		const updatedBoard = await updateBoardRecord(
			{
				id: board.id,
				title: 'Column Migration Board v2',
				description: 'Updated',
				icon: '🚀',
				columns: [
					{ ...COLUMNS[0], title: 'To Do Updated', position: 0 },
					{ ...COLUMNS[2], position: 1 }
				],
				now: new Date().toISOString()
			},
			ws
		);
		expect(updatedBoard.columns.map((column) => column.id)).toEqual(['todo', 'done']);
		expect(updatedBoard.columns[0].title).toBe('To Do Updated');

		const moved = await findTaskById(doingTask.id, ws);
		expect(moved?.columnId).toBe('todo');
		expect(moved?.position).toBe(2000);
		expect((await findTaskById(todoTask.id, ws))?.position).toBe(1000);
		expect((await findTaskById(doneTask.id, ws))?.columnId).toBe('done');

		const scores = await searchTasksFullTextBm25('Keep In Todo Searchable', ws);
		expect(scores.get(todoTask.id) ?? 0).toBeGreaterThan(0);
		expect(await searchTasksFullTextBm25('Keep In Todo Searchable', other)).toEqual(new Map());

		await deleteTaskById(todoTask.id, other);
		expect(await findTaskById(todoTask.id, ws)).not.toBeNull();
		await deleteTaskById(todoTask.id, ws);
		expect(await findTaskById(todoTask.id, ws)).toBeNull();

		await deleteTasksByBoard(board.id, other);
		expect((await listTasksByBoard(board.id, ws)).length).toBe(2);
		await deleteTasksByBoard(board.id, ws);
		expect(await listTasksByBoard(board.id, ws)).toEqual([]);

		const otherBoard = await insertBoard({
			workspaceId: other,
			title: 'Other Board',
			description: '',
			icon: '📋',
			columns: COLUMNS,
			isDefault: true,
			createdBy: 'Tester',
			now
		});
		await deleteKanbanByWorkspace(ws);
		expect(await listBoardRows(ws)).toEqual([]);
		expect((await listBoardRows(other)).map((item) => item.id)).toEqual([otherBoard.id]);
	});
});
