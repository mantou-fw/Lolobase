import { z } from 'zod';
import { normalizePagePath, normalizeSegment } from '../page/page-path.js';
import { ALL_PERMISSIONS, PAGE_RULE_PERMISSIONS } from './rbac.types.js';

export const permissionSchema = z.enum(ALL_PERMISSIONS);
export const pageRulePermissionSchema = z.enum(PAGE_RULE_PERMISSIONS);

export const roleSlugSchema = z
	.string()
	.trim()
	.min(2, 'Role slug must be at least 2 characters')
	.max(48, 'Role slug is too long')
	.transform((value) => normalizeSegment(value))
	.refine((value) => /^[a-z0-9-]+$/.test(value), 'Role slug may only contain letters, numbers, and hyphens');

export const pageAccessRuleSchema = z.object({
	match: z.enum(['exact', 'prefix', 'subtree']),
	path: z
		.string()
		.trim()
		.min(1, 'Rule path is required')
		.max(255)
		.transform((value) => (value === '*' ? '*' : normalizePagePath(value)))
		.refine((value) => value === '*' || value.length > 0, 'Invalid rule path'),
	effect: z.enum(['allow', 'deny']),
	permissions: z.array(pageRulePermissionSchema).min(1, 'Select at least one permission for the rule')
});

export const createRoleSchema = z.object({
	slug: roleSlugSchema,
	name: z.string().trim().min(2, 'Role name is required').max(64),
	description: z.string().trim().max(240).optional().default(''),
	permissions: z.array(permissionSchema).default(['pages:read', 'comments:read']),
	pageRules: z.array(pageAccessRuleSchema).optional().default([])
});

export const updateRoleSchema = z.object({
	slug: roleSlugSchema,
	name: z.string().trim().min(2, 'Role name is required').max(64),
	description: z.string().trim().max(240).optional().default(''),
	permissions: z.array(permissionSchema),
	pageRules: z.array(pageAccessRuleSchema).optional().default([])
});

export const deleteRoleSchema = z.object({
	slug: roleSlugSchema
});

export type CreateRoleInput = z.infer<typeof createRoleSchema>;
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;
