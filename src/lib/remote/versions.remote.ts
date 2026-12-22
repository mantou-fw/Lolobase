import { command, query } from '$app/server';
import { z } from 'zod';
import { pagePathSchema, restoreVersionSchema } from '#lib/domain/page/page.schema.js';
import { assertPagePermission, assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	comparePageVersions,
	getPageVersionHistory,
	restorePageVersion
} from '#lib/server/services/version.service.js';
import { fetchHomePage, fetchPageByPath, fetchSidebarTree } from './pages.remote.js';

export const fetchPageHistory = query(pagePathSchema, async (path) => {
	await assertPagePermission('pages:read', path);
	const workspace = await resolveActiveWorkspaceSlug();
	return getPageVersionHistory(path, workspace);
});

export const fetchVersionDiff = query(
	z.object({
		fromVersionId: z.string().min(1),
		toVersionId: z.string().min(1)
	}),
	async ({ fromVersionId, toVersionId }) => {
		await assertPermission('pages:read');
		const workspace = await resolveActiveWorkspaceSlug();
		return comparePageVersions(fromVersionId, toVersionId, workspace);
	}
);

export const restoreVersionCommand = command(restoreVersionSchema, async ({ path, versionId }) => {
	await assertPagePermission('pages:manage', path);
	const workspace = await resolveActiveWorkspaceSlug();
	const restored = await restorePageVersion(path, versionId, workspace);
	await Promise.all([
		fetchSidebarTree().refresh(),
		fetchHomePage().refresh(),
		fetchPageByPath(path).refresh(),
		fetchPageHistory(path).refresh()
	]);
	return restored;
});
