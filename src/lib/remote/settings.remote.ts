import { command, form, query } from '$app/server';
import { invalid } from '@sveltejs/kit';
import {
	loginPassphraseSchema,
	updateSettingsSchema
} from '#lib/domain/settings/settings.schema.js';
import {
	assertPermission,
	readAuthStatus,
	signInWithPassphrase,
	signOutSession
} from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	getWorkspaceSettings,
	getWorkspaceStats,
	updateWorkspaceSettings
} from '#lib/server/services/settings.service.js';
import { fetchSidebarTree } from './pages.remote.js';

export const fetchWorkspaceSettings = query(async () => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getWorkspaceSettings(workspace);
});

export const fetchWorkspaceStats = query(async () => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getWorkspaceStats(workspace);
});

export const fetchAuthStatus = query(async () => {
	return readAuthStatus();
});

export const updateSettingsForm = form(updateSettingsSchema, async (data) => {
	await assertPermission('workspaces:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await updateWorkspaceSettings(data, workspace);
	await Promise.all([fetchWorkspaceSettings().refresh(), fetchSidebarTree().refresh()]);
	return { saved: true, settings: updated };
});

export const signInPassphraseForm = form(loginPassphraseSchema, async (data, issue) => {
	const ok = signInWithPassphrase(data.passphrase);
	if (!ok) {
		invalid(issue.passphrase('Incorrect passphrase'));
	}
	await fetchAuthStatus().refresh();
	return { authenticated: true };
});

export const signOutCommand = command(async () => {
	signOutSession();
	await fetchAuthStatus().refresh();
	return { authenticated: false };
});
