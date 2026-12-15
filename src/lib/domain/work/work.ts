import { z } from 'zod';
import { formatDailyDate } from '../note/note-checklist.js';
import type { TaskPriority } from '../kanban/kanban.types.js';

export const questionSchema = z.string().trim().min(1).max(200);
export const briefSchema = z.object({
	date: z.iso.date().default(() => formatDailyDate()),
	mine: z.boolean().default(false)
});
export const askSchema = briefSchema.extend({
	question: questionSchema,
	timeZone: z.string().max(80).refine((tz) => {
		try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; }
		catch { return false; }
	}).optional()
});

export interface WorkSource {
	id: string;
	kind: 'task' | 'page' | 'note' | 'comment' | 'review';
	title: string;
	href: string;
	detail: string;
	updatedAt: string;
	pagePath?: string;
}

export interface WorkTask extends WorkSource {
	kind: 'task';
	dueDate: string;
	priority: TaskPriority;
	assignee: string;
	mine: boolean;
	done: boolean;
	columnId: string;
	position: number;
	doneColumnId?: string;
}

export interface WorkBrief {
	date: string;
	mine: boolean;
	open: number;
	overdue: number;
	today: number;
	tasks: WorkTask[];
	reviews: WorkSource[];
	discussions: WorkSource[];
	recent: WorkSource[];
	pinned: WorkSource[];
}

export interface WorkAnswer {
	question: string;
	summary: string;
	matches: number;
	evidence: { source: WorkSource; excerpt: string; related: WorkSource[] }[];
}

export function shiftDate(date: string, days: number): string {
	const value = new Date(date + 'T00:00:00Z');
	value.setUTCDate(value.getUTCDate() + days);
	return value.toISOString().slice(0, 10);
}

const priorityOrder = { urgent: 0, high: 1, medium: 2, low: 3 };

export function orderTasks(date: string) {
	function rank(t: WorkTask) {
		if (t.dueDate && t.dueDate < date) return 0;
		if (t.dueDate === date) return 1;
		if (t.priority === 'urgent') return 2;
		if (t.dueDate) return 3;
		return 4;
	}
	return (a: WorkTask, b: WorkTask) =>
		rank(a) - rank(b) || a.dueDate.localeCompare(b.dueDate) ||
		priorityOrder[a.priority] - priorityOrder[b.priority] ||
		b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}
