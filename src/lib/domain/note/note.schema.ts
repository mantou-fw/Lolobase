import { z } from 'zod';
import { normalizePagePath } from '../page/page-path.js';
import { pagePathSchema, publishStateSchema } from '../page/page.schema.js';
import { NOTE_COLORS } from './note.types.js';

export const noteColorSchema = z.enum(NOTE_COLORS);

export const noteTagsSchema = z
	.array(z.string().trim().min(1).max(40))
	.max(20)
	.transform((items) => [...new Set(items.map((tag) => tag.toLowerCase()))]);

export const dailyDateSchema = z
	.string()
	.trim()
	.regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format');

const optionalLinkedPagePathSchema = z
	.string()
	.trim()
	.max(255)
	.optional()
	.default('')
	.transform((val) => (val ? normalizePagePath(val) : ''));

export const noteListFilterSchema = z
	.object({
		view: z.enum(['active', 'pinned', 'daily', 'archived', 'all']).optional().default('active'),
		tag: z.string().trim().max(40).optional().default(''),
		query: z.string().trim().max(120).optional().default('')
	})
	.optional()
	.default({ view: 'active', tag: '', query: '' });

export const createNoteSchema = z.object({
	title: z.string().trim().max(160).optional().default(''),
	content: z.string().max(100_000).optional().default(''),
	tags: noteTagsSchema.optional().default([]),
	color: noteColorSchema.optional().default('default'),
	isPinned: z.boolean().optional().default(false),
	linkedPagePath: optionalLinkedPagePathSchema
});

export const updateNoteSchema = z.object({
	id: z.string().trim().min(1, 'Note ID is required'),
	title: z.string().trim().max(160).optional().default(''),
	content: z.string().max(100_000).optional().default(''),
	tags: noteTagsSchema.optional().default([]),
	color: noteColorSchema.optional().default('default'),
	isPinned: z.boolean().optional(),
	isArchived: z.boolean().optional(),
	linkedPagePath: optionalLinkedPagePathSchema
});

export const toggleNoteFlagSchema = z.object({
	id: z.string().trim().min(1, 'Note ID is required'),
	value: z.boolean()
});

export const toggleNoteChecklistSchema = z.object({
	id: z.string().trim().min(1, 'Note ID is required'),
	lineIndex: z.number().int().min(0)
});

export const deleteNoteSchema = z.object({
	id: z.string().trim().min(1, 'Note ID is required')
});

export const openDailyNoteSchema = z
	.object({
		date: dailyDateSchema.optional()
	})
	.optional()
	.default({});

export const promoteNoteToPageSchema = z.object({
	noteId: z.string().trim().min(1, 'Note ID is required'),
	path: pagePathSchema,
	title: z.string().trim().min(1, 'Page title is required').max(160),
	description: z.string().trim().max(300).optional().default(''),
	publishState: publishStateSchema.optional().default('published')
});

export const extractNoteTaskSchema = z.object({
	noteId: z.string().trim().min(1, 'Note ID is required'),
	boardId: z.string().trim().min(1, 'Kanban board is required'),
	columnId: z.string().trim().min(1, 'Target column is required'),
	title: z.string().trim().min(1, 'Task title is required').max(180),
	description: z.string().max(20_000).optional().default(''),
	priority: z.enum(['low', 'medium', 'high', 'urgent']).optional().default('medium')
});

export type CreateNoteInput = z.infer<typeof createNoteSchema>;
export type UpdateNoteInput = z.infer<typeof updateNoteSchema>;
export type PromoteNoteToPageInput = z.infer<typeof promoteNoteToPageSchema>;
export type ExtractNoteTaskInput = z.infer<typeof extractNoteTaskSchema>;
