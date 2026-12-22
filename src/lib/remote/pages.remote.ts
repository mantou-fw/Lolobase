import { command, query } from '$app/server';
import { z } from 'zod';
import {
	createPageSchema,
	deletePageSchema,
	movePageSchema,
	pagePathSchema,
	togglePageFlagSchema,
	updatePageSchema
} from '#lib/domain/page/page.schema.js';
import { workspaceSlugSchema } from '#lib/domain/workspace/workspace.schema.js';
import {
	assertPagePermission,
	assertPermission,
	assertWorkspacePagePermission,
	assertWorkspacePermission
} from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { renderMarkdownDocument } from '#lib/server/services/markdown.service.js';
import {
	createPage,
	deletePage,
	getHomePageDetail,
	getPageDetailByPath,
	getSidebarTree,
	listPageSummaries,
	movePagePath,
	togglePageLocked,
	togglePagePinned,
	updatePage
} from '#lib/server/services/page.service.js';

export const fetchHomePage = query(async () => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getHomePageDetail(workspace, actor.rbacRole);
});

export const fetchPageByPath = query(pagePathSchema, async (path) => {
	const actor = await assertPagePermission('pages:read', path);
	const workspace = await resolveActiveWorkspaceSlug();
	return getPageDetailByPath(path, workspace, actor.rbacRole);
});

export const fetchWorkspaceHomePage = query(workspaceSlugSchema, async (workspaceSlug) => {
	const access = await assertWorkspacePermission(workspaceSlug, 'pages:read');
	return getHomePageDetail(workspaceSlug, access.membership.role);
});

export const fetchWorkspacePageByPath = query(
	z.object({
		workspaceSlug: workspaceSlugSchema,
		path: pagePathSchema
	}),
	async ({ workspaceSlug, path }) => {
		const access = await assertWorkspacePagePermission(workspaceSlug, 'pages:read', path);
		return getPageDetailByPath(path, workspaceSlug, access.membership.role);
	}
);

export const fetchSidebarTree = query(async () => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getSidebarTree(workspace, actor.rbacRole);
});

export const fetchAllPageSummaries = query(async () => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listPageSummaries(workspace, actor.rbacRole);
});

async function refreshPageState(...paths: string[]): Promise<void> {
	const uniquePaths = [...new Set(paths.filter(Boolean))];
	await Promise.all([
		fetchSidebarTree().refresh(),
		fetchHomePage().refresh(),
		fetchAllPageSummaries().refresh(),
		...uniquePaths.map((pagePath) => fetchPageByPath(pagePath).refresh())
	]);
}

export const previewMarkdown = command(
	z.object({ content: z.string().max(500_000) }),
	async ({ content }) => {
		await assertPermission('pages:read');
		return renderMarkdownDocument(content);
	}
);

export const createPageCommand = command(createPageSchema, async (input) => {
	await assertPagePermission('pages:write', input.path);
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await createPage(input, workspace);
	await refreshPageState(created.path);
	return created;
});

export const updatePageCommand = command(updatePageSchema, async (input) => {
	await assertPagePermission('pages:write', input.currentPath);
	if (input.path !== input.currentPath) {
		await assertPagePermission('pages:manage', input.currentPath);
		await assertPagePermission('pages:write', input.path);
	}
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await updatePage(input, workspace);
	await refreshPageState(input.currentPath, updated.path);
	return updated;
});

export const movePageCommand = command(movePageSchema, async ({ fromPath, toPath }) => {
	await assertPagePermission('pages:manage', fromPath);
	await assertPagePermission('pages:write', toPath);
	const workspace = await resolveActiveWorkspaceSlug();
	const moved = await movePagePath(fromPath, toPath, workspace);
	await refreshPageState(fromPath, moved.path);
	return moved;
});

export const deletePageCommand = command(deletePageSchema, async ({ path }) => {
	await assertPagePermission('pages:delete', path);
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deletePage(path, workspace);
	await refreshPageState(path);
	return result;
});

export const togglePagePinCommand = command(togglePageFlagSchema, async ({ path, value }) => {
	await assertPagePermission('pages:manage', path);
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await togglePagePinned(path, value, workspace);
	await refreshPageState(path);
	return updated;
});

export const togglePageLockCommand = command(togglePageFlagSchema, async ({ path, value }) => {
	await assertPagePermission('pages:manage', path);
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await togglePageLocked(path, value, workspace);
	await refreshPageState(path);
	return updated;
});
