import { z } from 'zod';
import { normalizePagePath, normalizeSegment } from '../page/page-path.js';
import {
	KANBAN_COLUMN_COLORS,
	TASK_PRIORITIES,
	type KanbanColumn,
	type TaskChecklistItem
} from './kanban.types.js';

export const DEFAULT_KANBAN_COLUMNS: KanbanColumn[] = [
	{ id: 'backlog', title: 'Backlog', color: 'slate', wipLimit: 0, position: 0 },
	{ id: 'todo', title: 'To Do', color: 'sky', wipLimit: 0, position: 1 },
	{ id: 'in-progress', title: 'In Progress', color: 'amber', wipLimit: 5, position: 2 },
	{ id: 'done', title: 'Done', color: 'emerald', wipLimit: 0, position: 3 }
];

export const taskPrioritySchema = z.enum(TASK_PRIORITIES);
export const kanbanColumnColorSchema = z.enum(KANBAN_COLUMN_COLORS);

export const kanbanColumnSchema = z.object({
	id: z
		.string()
		.trim()
		.min(1, 'Column ID is required')
		.max(48)
		.transform((val) => normalizeSegment(val) || 'col'),
	title: z.string().trim().min(1, 'Column title is required').max(60),
	color: kanbanColumnColorSchema.default('slate'),
	wipLimit: z.number().int().min(0).max(999).default(0),
	position: z.number().int().min(0).default(0)
});

export const taskChecklistItemSchema = z.object({
	id: z.string().trim().min(1).max(64),
	text: z.string().trim().min(1, 'Subtask text is required').max(240),
	done: z.boolean().default(false)
});

const taskTagsSchema = z
	.array(z.string().trim().min(1).max(40))
	.max(20)
	.transform((items) => [...new Set(items.map((tag) => tag.toLowerCase()))]);

const optionalDueDateSchema = z
	.string()
	.trim()
	.optional()
	.default('')
	.refine((val) => val === '' || z.iso.date().safeParse(val).success, 'Due date must be YYYY-MM-DD');

const optionalLinkedPagePathSchema = z
	.string()
	.trim()
	.max(255)
	.optional()
	.default('')
	.transform((val) => (val ? normalizePagePath(val) : ''));

export function normalizeKanbanColumns(columns: KanbanColumn[]): KanbanColumn[] {
	const seen = new Set<string>();
	return columns.map((col, index) => {
		let id = normalizeSegment(col.id || col.title) || `col-${index + 1}`;
		while (seen.has(id)) {
			id = `${id}-${index + 1}`;
		}
		seen.add(id);
		return {
			id,
			title: col.title.trim() || `Column ${index + 1}`,
			color: KANBAN_COLUMN_COLORS.includes(col.color) ? col.color : 'slate',
			wipLimit: Math.max(0, Math.floor(Number(col.wipLimit) || 0)),
			position: index
		};
	});
}

export function parseKanbanColumns(rawJson: string | undefined): KanbanColumn[] {
	if (!rawJson) return DEFAULT_KANBAN_COLUMNS.map((c) => ({ ...c }));
	try {
		const parsed = JSON.parse(rawJson);
		if (!Array.isArray(parsed) || parsed.length === 0) {
			return DEFAULT_KANBAN_COLUMNS.map((c) => ({ ...c }));
		}
		const valid: KanbanColumn[] = [];
		for (const item of parsed) {
			const result = kanbanColumnSchema.safeParse(item);
			if (result.success) {
				valid.push(result.data);
			}
		}
		return valid.length > 0
			? normalizeKanbanColumns(valid)
			: DEFAULT_KANBAN_COLUMNS.map((c) => ({ ...c }));
	} catch {
		return DEFAULT_KANBAN_COLUMNS.map((c) => ({ ...c }));
	}
}

export function parseTaskChecklist(rawJson: string | undefined): TaskChecklistItem[] {
	if (!rawJson) return [];
	try {
		const parsed = JSON.parse(rawJson);
		if (!Array.isArray(parsed)) return [];
		const items: TaskChecklistItem[] = [];
		for (const item of parsed) {
			const result = taskChecklistItemSchema.safeParse(item);
			if (result.success) {
				items.push(result.data);
			}
		}
		return items;
	} catch {
		return [];
	}
}

export const createBoardSchema = z.object({
	title: z.string().trim().min(1, 'Board title is required').max(120),
	description: z.string().trim().max(300).optional().default(''),
	icon: z.string().trim().max(16).optional().default('📋'),
	columns: z
		.array(kanbanColumnSchema)
		.min(1, 'At least one column is required')
		.max(12)
		.optional()
});

export const updateBoardSchema = z.object({
	id: z.string().trim().min(1, 'Board ID is required'),
	title: z.string().trim().min(1, 'Board title is required').max(120),
	description: z.string().trim().max(300).optional().default(''),
	icon: z.string().trim().max(16).optional().default('📋'),
	columns: z.array(kanbanColumnSchema).min(1, 'At least one column is required').max(12)
});

export const deleteBoardSchema = z.object({
	id: z.string().trim().min(1, 'Board ID is required')
});

export const createTaskSchema = z.object({
	boardId: z.string().trim().min(1, 'Board ID is required'),
	columnId: z.string().trim().min(1, 'Column ID is required'),
	title: z.string().trim().min(1, 'Task title is required').max(180),
	description: z.string().max(40_000).optional().default(''),
	priority: taskPrioritySchema.optional().default('medium'),
	dueDate: optionalDueDateSchema,
	tags: taskTagsSchema.optional().default([]),
	assigneeId: z.string().trim().max(120).optional().default(''),
	assigneeName: z.string().trim().max(120).optional().default(''),
	checklist: z.array(taskChecklistItemSchema).max(100).optional().default([]),
	linkedPagePath: optionalLinkedPagePathSchema,
	linkedNoteId: z.string().trim().max(120).optional().default('')
});

export const updateTaskSchema = z.object({
	id: z.string().trim().min(1, 'Task ID is required'),
	columnId: z.string().trim().min(1).optional(),
	title: z.string().trim().min(1, 'Task title is required').max(180),
	description: z.string().max(40_000).optional().default(''),
	priority: taskPrioritySchema.optional().default('medium'),
	dueDate: optionalDueDateSchema,
	tags: taskTagsSchema.optional().default([]),
	assigneeId: z.string().trim().max(120).optional().default(''),
	assigneeName: z.string().trim().max(120).optional().default(''),
	checklist: z.array(taskChecklistItemSchema).max(100).optional().default([]),
	linkedPagePath: optionalLinkedPagePathSchema,
	linkedNoteId: z.string().trim().max(120).optional().default('')
});

export const moveTaskSchema = z.object({
	id: z.string().trim().min(1, 'Task ID is required'),
	targetColumnId: z.string().trim().min(1, 'Target column is required'),
	targetIndex: z.number().int().min(0)
});

export const deleteTaskSchema = z.object({
	id: z.string().trim().min(1, 'Task ID is required')
});

export type CreateBoardInput = z.infer<typeof createBoardSchema>;
export type UpdateBoardInput = z.infer<typeof updateBoardSchema>;
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type MoveTaskInput = z.infer<typeof moveTaskSchema>;
