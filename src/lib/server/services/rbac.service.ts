import type { CreateRoleInput, UpdateRoleInput } from '../../domain/rbac/rbac.schema.js';
import {
	ALL_PERMISSIONS,
	type RbacRole,
	type RbacRoleWithUsage
} from '../../domain/rbac/rbac.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	deleteRoleById,
	findRoleBySlug,
	insertRole,
	listAllRoles,
	updateRoleRecord
} from '../repositories/rbac.repo.js';
import { countUsersByRole, reassignUsersFromRole } from '../repositories/user.repo.js';

export async function listRolesWithUsage(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<RbacRoleWithUsage[]> {
	const [roles, usageCounts] = await Promise.all([
		listAllRoles(workspaceSlug),
		countUsersByRole(workspaceSlug)
	]);
	return roles.map((role) => ({
		...role,
		userCount: usageCounts.get(role.slug) ?? 0
	}));
}

export async function resolveRoleBySlug(
	slug: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<RbacRole> {
	const direct = await findRoleBySlug(slug, workspaceSlug);
	if (direct) return direct;
	const fallback = await findRoleBySlug('viewer', workspaceSlug);
	if (fallback) return fallback;
	throw new Error('RBAC roles have not been initialized');
}

export async function createCustomRole(
	input: CreateRoleInput,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<RbacRole> {
	const existing = await findRoleBySlug(input.slug, workspaceSlug);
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
		workspaceSlug,
		now: new Date().toISOString()
	});
}

export async function updateRole(
	input: UpdateRoleInput,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<RbacRole> {
	const existing = await findRoleBySlug(input.slug, workspaceSlug);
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
		workspaceSlug,
		now: new Date().toISOString()
	});
}

export async function deleteCustomRole(
	slug: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedSlug: string }> {
	const existing = await findRoleBySlug(slug, workspaceSlug);
	if (!existing) {
		throw new Error(`Role "${slug}" not found`);
	}
	if (existing.isSystem) {
		throw new Error(`System role "${slug}" cannot be deleted`);
	}

	await reassignUsersFromRole(existing.slug, 'viewer', workspaceSlug);
	await deleteRoleById(existing.id, workspaceSlug);
	return { deletedSlug: existing.slug };
}
