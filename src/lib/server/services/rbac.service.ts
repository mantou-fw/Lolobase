import type { CreateRoleInput, UpdateRoleInput } from '../../domain/rbac/rbac.schema.js';
import {
	ALL_PERMISSIONS,
	type RbacRole,
	type RbacRoleWithUsage
} from '../../domain/rbac/rbac.types.js';
import {
	deleteRoleById,
	findRoleBySlug,
	insertRole,
	listAllRoles,
	updateRoleRecord
} from '../repositories/rbac.repo.js';
import { countUsersByRole, reassignUsersFromRole } from '../repositories/user.repo.js';

export async function listRolesWithUsage(): Promise<RbacRoleWithUsage[]> {
	const [roles, usageCounts] = await Promise.all([listAllRoles(), countUsersByRole()]);
	return roles.map((role) => ({
		...role,
		userCount: usageCounts.get(role.slug) ?? 0
	}));
}

export async function resolveRoleBySlug(slug: string): Promise<RbacRole> {
	const direct = await findRoleBySlug(slug);
	if (direct) return direct;
	const fallback = await findRoleBySlug('viewer');
	if (fallback) return fallback;
	throw new Error('RBAC roles have not been initialized');
}

export async function createCustomRole(input: CreateRoleInput): Promise<RbacRole> {
	const existing = await findRoleBySlug(input.slug);
	if (existing) {
		throw new Error(`Role "${input.slug}" already exists`);
	}

	return insertRole({
		slug: input.slug,
		name: input.name,
		description: input.description,
		permissions: [...new Set(input.permissions)],
		pageRules: input.pageRules,
		isSystem: false,
		now: new Date().toISOString()
	});
}

export async function updateRole(input: UpdateRoleInput): Promise<RbacRole> {
	const existing = await findRoleBySlug(input.slug);
	if (!existing) {
		throw new Error(`Role "${input.slug}" not found`);
	}

	const permissions =
		existing.slug === 'admin' ? [...ALL_PERMISSIONS] : [...new Set(input.permissions)];

	return updateRoleRecord({
		id: existing.id,
		name: input.name,
		description: input.description,
		permissions,
		pageRules: existing.slug === 'admin' ? [] : input.pageRules,
		now: new Date().toISOString()
	});
}

export async function deleteCustomRole(slug: string): Promise<{ deletedSlug: string }> {
	const existing = await findRoleBySlug(slug);
	if (!existing) {
		throw new Error(`Role "${slug}" not found`);
	}
	if (existing.isSystem) {
		throw new Error(`System role "${slug}" cannot be deleted`);
	}

	await reassignUsersFromRole(existing.slug, 'viewer');
	await deleteRoleById(existing.id);
	return { deletedSlug: existing.slug };
}
