import { z } from 'zod';
import { roleSlugSchema } from '../rbac/rbac.schema.js';

export const userRoleSchema = roleSlugSchema;

export const signUpSchema = z.object({
	name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
	email: z
		.string()
		.trim()
		.email('Enter a valid email address')
		.max(160)
		.transform((value) => value.toLowerCase()),
	password: z.string().min(6, 'Password must be at least 6 characters').max(128)
});

export const signInSchema = z.object({
	email: z
		.string()
		.trim()
		.email('Enter a valid email address')
		.max(160)
		.transform((value) => value.toLowerCase()),
	password: z.string().min(1, 'Password is required').max(128)
});

export const updateUserRoleSchema = z.object({
	userId: z.string().trim().min(1, 'User ID is required'),
	role: userRoleSchema
});

export type SignUpInput = z.infer<typeof signUpSchema>;
export type SignInInput = z.infer<typeof signInSchema>;
