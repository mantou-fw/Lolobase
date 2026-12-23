import { z } from 'zod';
import { isReservedPath, normalizeSegment } from '../page/page-path.js';
import { pagePathSchema } from '../page/page.schema.js';

export const workspaceSlugSchema = z
	.string()
	.trim()
	.min(1, 'Workspace slug is required')
	.max(64, 'Workspace slug is too long')
	.transform((value) => normalizeSegment(value))
	.refine((value) => value.length > 0, 'Workspace slug must contain letters or numbers')
	.refine((value) => !isReservedPath(value), 'Workspace slug cannot start with "_"');

export const createWorkspaceSchema = z.object({
	slug: workspaceSlugSchema,
	name: z.string().trim().min(1, 'Workspace name is required').max(80, 'Workspace name is too long'),
	description: z.string().trim().max(240).optional().default(''),
	icon: z.string().trim().max(16).optional().default('📚'),
	homePath: pagePathSchema.optional().default('home'),
	seedStarterPage: z.boolean().optional().default(true),
	sourceOfTruth: z.enum(['database', 'git']).optional()
});

export const updateWorkspaceSchema = z.object({
	slug: workspaceSlugSchema,
	name: z.string().trim().min(1, 'Workspace name is required').max(80),
	description: z.string().trim().max(240).optional().default(''),
	icon: z.string().trim().max(16).optional().default('📚'),
	homePath: pagePathSchema,
	showDraftsInSidebar: z.boolean().optional().default(true),
	requireApprovalForEdits: z.boolean().optional().default(false),
	sourceOfTruth: z.enum(['database', 'git']).optional()
});

export const switchWorkspaceSchema = z.object({
	slug: workspaceSlugSchema
});

export const deleteWorkspaceSchema = z.object({
	slug: workspaceSlugSchema
});

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;
