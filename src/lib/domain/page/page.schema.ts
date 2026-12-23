import { z } from 'zod';
import { isReservedPath, isValidPagePath, normalizePagePath, normalizeSegment } from './page-path.js';

export const publishStateSchema = z.enum(['published', 'draft']);

export const pagePathSchema = z
	.string()
	.trim()
	.min(1, 'Path is required')
	.max(255, 'Path is too long')
	.transform((value) => normalizePagePath(value))
	.refine((value) => value.length > 0, 'Path must contain letters or numbers')
	.refine((value) => !isReservedPath(value), 'Path is reserved (leading "_" or a reserved route segment)')
	.refine((value) => isValidPagePath(value), 'Path must be a canonical wiki page path');

export const tagListSchema = z
	.union([z.array(z.string()), z.string()])
	.optional()
	.default([])
	.transform((input) => {
		const raw = Array.isArray(input) ? input : input.split(',');
		const unique = new Set<string>();
		for (const item of raw) {
			const normalized = normalizeSegment(item);
			if (normalized) unique.add(normalized);
		}
		return [...unique].slice(0, 20);
	});

export const createPageSchema = z.object({
	path: pagePathSchema,
	title: z.string().trim().min(1, 'Title is required').max(180, 'Title is too long'),
	description: z.string().trim().max(400, 'Description is too long').optional().default(''),
	icon: z.string().trim().max(16).optional().default(''),
	content: z.string().max(500_000, 'Content exceeds limit').optional().default(''),
	tags: tagListSchema,
	publishState: publishStateSchema.optional().default('published'),
	reason: z.string().trim().max(240).optional().default('Initial version')
});

export const updatePageSchema = z.object({
	currentPath: pagePathSchema,
	path: pagePathSchema,
	title: z.string().trim().min(1, 'Title is required').max(180, 'Title is too long'),
	description: z.string().trim().max(400, 'Description is too long').optional().default(''),
	icon: z.string().trim().max(16).optional().default(''),
	content: z.string().max(500_000, 'Content exceeds limit').optional().default(''),
	tags: tagListSchema,
	publishState: publishStateSchema.optional().default('published'),
	reason: z.string().trim().max(240).optional().default('')
});

export const movePageSchema = z.object({
	fromPath: pagePathSchema,
	toPath: pagePathSchema
});

export const deletePageSchema = z.object({
	path: pagePathSchema
});

export const togglePageFlagSchema = z.object({
	path: pagePathSchema,
	value: z.boolean()
});

export const restoreVersionSchema = z.object({
	path: pagePathSchema,
	versionId: z.string().trim().min(1, 'Version ID is required')
});

export const searchPagesSchema = z.object({
	query: z.string().trim().max(200).optional().default(''),
	tags: z.array(z.string()).optional().default([]),
	publishState: z.enum(['all', 'published', 'draft']).optional().default('all'),
	limit: z.number().int().min(1).max(100).optional().default(30)
});

export type CreatePageInput = z.infer<typeof createPageSchema>;
export type UpdatePageInput = z.infer<typeof updatePageSchema>;
export type SearchPagesInput = z.infer<typeof searchPagesSchema>;
