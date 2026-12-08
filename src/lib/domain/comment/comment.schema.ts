import { z } from 'zod';
import { pagePathSchema } from '../page/page.schema.js';

export const createCommentSchema = z.object({
	pagePath: pagePathSchema,
	body: z.string().trim().min(1, 'Comment cannot be empty').max(4000, 'Comment is too long'),
	parentId: z.string().trim().max(120).optional().default(''),
	quoteText: z.string().trim().max(500).optional().default(''),
	sectionId: z.string().trim().max(160).optional().default('')
});

export const resolveCommentSchema = z.object({
	commentId: z.string().trim().min(1, 'Comment ID is required'),
	resolved: z.boolean()
});

export const deleteCommentSchema = z.object({
	commentId: z.string().trim().min(1, 'Comment ID is required')
});

export type CreateCommentInput = z.infer<typeof createCommentSchema>;
