import { z } from 'zod';
import { pagePathSchema } from '../page/page.schema.js';

export const createFolderSchema = z.object({
	path: pagePathSchema,
	label: z.string().trim().max(80).optional().default(''),
	icon: z.string().trim().max(16).optional().default('')
});

export const renameFolderSchema = z.object({
	fromPath: pagePathSchema,
	toPath: pagePathSchema,
	label: z.string().trim().max(80).optional().default('')
});

export const deleteFolderSchema = z.object({
	path: pagePathSchema
});

export type CreateFolderInput = z.infer<typeof createFolderSchema>;
export type RenameFolderInput = z.infer<typeof renameFolderSchema>;
