import type { KanbanColumn, KanbanTask, TaskChecklistItem, TaskDueStatus } from './kanban.types.js';

export interface TaskPositionUpdate {
	id: string;
	columnId: string;
	position: number;
}

export function isDoneColumn(column: Pick<KanbanColumn, 'id' | 'title'>): boolean {
	const id = column.id.toLowerCase();
	const title = column.title.trim().toLowerCase();
	return (
		id === 'done' ||
		id === 'completed' ||
		id === 'closed' ||
		title === 'done' ||
		title === 'completed' ||
		title === 'closed' ||
		title === '已完成'
	);
}

/**
 * Computes normalized 0-indexed position updates when moving a task within a column
 * or across two columns. Only returns rows whose columnId or position actually changed.
 */
export function computeTaskMoveUpdates(
	tasks: ReadonlyArray<Pick<KanbanTask, 'id' | 'columnId' | 'position'>>,
	taskId: string,
	targetColumnId: string,
	targetIndex: number
): TaskPositionUpdate[] {
	const moving = tasks.find((task) => task.id === taskId);
	if (!moving) return [];

	const sourceColumnId = moving.columnId;
	const sortByPos = (
		a: Pick<KanbanTask, 'id' | 'position'>,
		b: Pick<KanbanTask, 'id' | 'position'>
	) => a.position - b.position || a.id.localeCompare(b.id);

	if (sourceColumnId === targetColumnId) {
		const columnTasks = tasks
			.filter((t) => t.columnId === sourceColumnId && t.id !== taskId)
			.sort(sortByPos);
		const clampedIndex = Math.max(0, Math.min(targetIndex, columnTasks.length));
		columnTasks.splice(clampedIndex, 0, moving);

		const updates: TaskPositionUpdate[] = [];
		columnTasks.forEach((task, idx) => {
			if (task.position !== idx || task.columnId !== targetColumnId) {
				updates.push({ id: task.id, columnId: targetColumnId, position: idx });
			}
		});
		return updates;
	}

	const sourceTasks = tasks
		.filter((t) => t.columnId === sourceColumnId && t.id !== taskId)
		.sort(sortByPos);
	const destTasks = tasks
		.filter((t) => t.columnId === targetColumnId && t.id !== taskId)
		.sort(sortByPos);

	const clampedIndex = Math.max(0, Math.min(targetIndex, destTasks.length));
	destTasks.splice(clampedIndex, 0, moving);

	const updates: TaskPositionUpdate[] = [];
	sourceTasks.forEach((task, idx) => {
		if (task.position !== idx) {
			updates.push({ id: task.id, columnId: sourceColumnId, position: idx });
		}
	});
	destTasks.forEach((task, idx) => {
		if (task.id === taskId || task.position !== idx || task.columnId !== targetColumnId) {
			updates.push({ id: task.id, columnId: targetColumnId, position: idx });
		}
	});

	return updates;
}

export function getTaskDueStatus(
	dueDate: string,
	completed = false,
	todayIso?: string
): TaskDueStatus {
	if (!dueDate || completed) return 'none';
	const today =
		todayIso ??
		(() => {
			const now = new Date();
			const y = now.getFullYear();
			const m = String(now.getMonth() + 1).padStart(2, '0');
			const d = String(now.getDate()).padStart(2, '0');
			return `${y}-${m}-${d}`;
		})();

	if (dueDate < today) return 'overdue';

	const todayMs = Date.parse(`${today}T00:00:00Z`);
	const dueMs = Date.parse(`${dueDate}T00:00:00Z`);
	if (Number.isNaN(todayMs) || Number.isNaN(dueMs)) return 'upcoming';

	const diffDays = Math.round((dueMs - todayMs) / (24 * 60 * 60 * 1000));
	if (diffDays <= 2) return 'due-soon';
	return 'upcoming';
}

export function getChecklistProgress(items: ReadonlyArray<TaskChecklistItem>): {
	total: number;
	completed: number;
	percent: number;
} {
	const total = items.length;
	if (total === 0) return { total: 0, completed: 0, percent: 0 };
	const completed = items.filter((item) => item.done).length;
	return {
		total,
		completed,
		percent: Math.round((completed / total) * 100)
	};
}
