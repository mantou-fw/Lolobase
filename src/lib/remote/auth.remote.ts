import { command, query } from '$app/server';
import {
	signInSchema,
	signUpSchema,
	updateUserRoleSchema
} from '#lib/domain/auth/auth.schema.js';
import { assertIsAdmin, clearNativeAuthCookie, readAuthSessionState, setNativeAuthCookie } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	changeUserRole,
	listAllUsers,
	loginUser,
	registerUser
} from '#lib/server/services/auth.service.js';

export const fetchAuthSession = query(async () => {
	return readAuthSessionState();
});

export const fetchUsersList = query(async () => {
	await assertIsAdmin();
	return listAllUsers();
});

export const signUpCommand = command(signUpSchema, async (input) => {
	const result = await registerUser(input);
	setNativeAuthCookie(result.accessToken);
	await fetchAuthSession().refresh();
	return result.user;
});

export const signInCommand = command(signInSchema, async (input) => {
	const result = await loginUser(input);
	setNativeAuthCookie(result.accessToken);
	await fetchAuthSession().refresh();
	return result.user;
});

export const signOutUserCommand = command(async () => {
	clearNativeAuthCookie();
	await fetchAuthSession().refresh();
	return { signedOut: true };
});

export const updateUserRoleCommand = command(updateUserRoleSchema, async ({ userId, role }) => {
	await assertIsAdmin();
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await changeUserRole(userId, role, workspace);
	await Promise.all([fetchUsersList().refresh(), fetchAuthSession().refresh()]);
	return updated;
});
