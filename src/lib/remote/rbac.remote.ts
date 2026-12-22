import { command, query } from '$app/server';
import {
	createRoleSchema,
	deleteRoleSchema,
	updateRoleSchema
} from '#lib/domain/rbac/rbac.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	createCustomRole,
	deleteCustomRole,
	listRolesWithUsage,
	updateRole
} from '#lib/server/services/rbac.service.js';
import { fetchAuthSession, fetchUsersList } from './auth.remote.js';

export const fetchRbacRoles = query(async () => {
	await assertPermission('rbac:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	return listRolesWithUsage(workspace);
});

export const createRbacRoleCommand = command(createRoleSchema, async (input) => {
	await assertPermission('rbac:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await createCustomRole(input, workspace);
	await fetchRbacRoles().refresh();
	return created;
});

export const updateRbacRoleCommand = command(updateRoleSchema, async (input) => {
	await assertPermission('rbac:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await updateRole(input, workspace);
	await Promise.all([fetchRbacRoles().refresh(), fetchAuthSession().refresh()]);
	return updated;
});

export const deleteRbacRoleCommand = command(deleteRoleSchema, async ({ slug }) => {
	await assertPermission('rbac:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deleteCustomRole(slug, workspace);
	await Promise.all([
		fetchRbacRoles().refresh(),
		fetchUsersList().refresh(),
		fetchAuthSession().refresh()
	]);
	return result;
});
