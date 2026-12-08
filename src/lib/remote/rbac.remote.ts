import { command, query } from '$app/server';
import {
	createRoleSchema,
	deleteRoleSchema,
	updateRoleSchema
} from '#lib/domain/rbac/rbac.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import {
	createCustomRole,
	deleteCustomRole,
	listRolesWithUsage,
	updateRole
} from '#lib/server/services/rbac.service.js';
import { fetchAuthSession, fetchUsersList } from './auth.remote.js';

export const fetchRbacRoles = query(async () => {
	await assertPermission('rbac:manage');
	return listRolesWithUsage();
});

export const createRbacRoleCommand = command(createRoleSchema, async (input) => {
	await assertPermission('rbac:manage');
	const created = await createCustomRole(input);
	await fetchRbacRoles().refresh();
	return created;
});

export const updateRbacRoleCommand = command(updateRoleSchema, async (input) => {
	await assertPermission('rbac:manage');
	const updated = await updateRole(input);
	await Promise.all([fetchRbacRoles().refresh(), fetchAuthSession().refresh()]);
	return updated;
});

export const deleteRbacRoleCommand = command(deleteRoleSchema, async ({ slug }) => {
	await assertPermission('rbac:manage');
	const result = await deleteCustomRole(slug);
	await Promise.all([
		fetchRbacRoles().refresh(),
		fetchUsersList().refresh(),
		fetchAuthSession().refresh()
	]);
	return result;
});
