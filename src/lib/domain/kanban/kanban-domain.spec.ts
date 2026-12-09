import { describe, expect, it } from 'vitest';
import { computeTaskMoveUpdates, getChecklistProgress, getTaskDueStatus } from './kanban-order.js';
import {
	createTaskSchema,
	DEFAULT_KANBAN_COLUMNS,
	parseKanbanColumns,
	parseTaskChecklist
} from './kanban.schema.js';

describe('kanban domain ordering, parsing, and helpers', () => {
	it('reorders tasks cleanly within the same column', () => {
		const tasks = [
			{ id: 't1', columnId: 'todo', position: 0 },
			{ id: 't2', columnId: 'todo', position: 1 },
			{ id: 't3', columnId: 'todo', position: 2 }
		];

		const updates = computeTaskMoveUpdates(tasks, 't3', 'todo', 0);
		expect(updates).toEqual([
			{ id: 't3', columnId: 'todo', position: 0 },
			{ id: 't1', columnId: 'todo', position: 1 },
			{ id: 't2', columnId: 'todo', position: 2 }
		]);
	});

	it('moves a task across columns and normalizes both columns', () => {
		const tasks = [
			{ id: 't1', columnId: 'todo', position: 0 },
			{ id: 't2', columnId: 'todo', position: 1 },
			{ id: 't3', columnId: 'doing', position: 0 }
		];

		const updates = computeTaskMoveUpdates(tasks, 't1', 'doing', 1);
		expect(updates).toEqual([
			{ id: 't2', columnId: 'todo', position: 0 },
			{ id: 't1', columnId: 'doing', position: 1 }
		]);
	});

	it('falls back to default columns on invalid JSON and parses valid checklist JSON', () => {
		expect(parseKanbanColumns('invalid-json')).toEqual(DEFAULT_KANBAN_COLUMNS);
		const customCols = parseKanbanColumns(
			JSON.stringify([
				{ id: 'inbox', title: 'Inbox', color: 'sky', wipLimit: 3, position: 0 },
				{ id: 'shipped', title: 'Shipped', color: 'emerald', wipLimit: 0, position: 1 }
			])
		);
		expect(customCols.map((c) => c.id)).toEqual(['inbox', 'shipped']);

		const checklist = parseTaskChecklist(
			JSON.stringify([
				{ id: '1', text: 'Write tests', done: true },
				{ id: '2', text: 'Build UI', done: false }
			])
		);
		expect(getChecklistProgress(checklist)).toEqual({ total: 2, completed: 1, percent: 50 });
	});

	it('classifies due dates accurately and validates task creation schema', () => {
		expect(getTaskDueStatus('2026-12-08', false, '2026-12-09')).toBe('overdue');
		expect(getTaskDueStatus('2026-12-10', false, '2026-12-09')).toBe('due-soon');
		expect(getTaskDueStatus('2026-12-20', false, '2026-12-09')).toBe('upcoming');
		expect(getTaskDueStatus('2026-12-01', true, '2026-12-09')).toBe('none');

		const parsed = createTaskSchema.parse({
			boardId: 'kanban_board:1',
			columnId: 'todo',
			title: 'Ship Kanban',
			tags: ['Feature', 'feature'],
			dueDate: '2026-12-15',
			linkedPagePath: 'Architecture/Overview'
		});
		expect(parsed.tags).toEqual(['feature']);
		expect(parsed.linkedPagePath).toBe('architecture/overview');
	});
});
