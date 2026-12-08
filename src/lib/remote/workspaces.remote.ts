import { command, query } from '$app/server';
import {
	createWorkspaceSchema,
	deleteWorkspaceSchema,
	switchWorkspaceSchema,
	updateWorkspaceSchema,
	workspaceSlugSchema
} from '#lib/domain/workspace/workspace.schema.js';
import { DEFAULT_WORKSPACE_SLUG } from '#lib/domain/workspace/workspace.types.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import {
	resolveActiveWorkspaceSlug,
	setActiveWorkspaceCookie
} from '#lib/server/security/workspace-context.js';
import {
	createWorkspace,
	deleteWorkspace,
	getWorkspaceBySlug,
	getWorkspaceOrDefault,
	listWorkspacesWithCounts,
	updateWorkspace
} from '#lib/server/services/workspace.service.js';
import { fetchPendingProposalCount } from './approvals.remote.js';
import { fetchAssets } from './assets.remote.js';
import { fetchDrawings } from './drawings.remote.js';
import { fetchFolders } from './folders.remote.js';
import { fetchKnowledgeGraph } from './graph.remote.js';
import { fetchAllPageSummaries, fetchHomePage, fetchSidebarTree } from './pages.remote.js';
import { fetchWorkspaceSettings, fetchWorkspaceStats } from './settings.remote.js';
import { fetchAllTags } from './tags.remote.js';

export const fetchWorkspaces = query(async () => {
	await assertPermission('pages:read');
	return listWorkspacesWithCounts();
});

export const fetchActiveWorkspace = query(async () => {
	await assertPermission('pages:read');
	const slug = await resolveActiveWorkspaceSlug();
	return getWorkspaceOrDefault(slug);
});

export const fetchWorkspaceBySlug = query(workspaceSlugSchema, async (slug) => {
	await assertPermission('pages:read');
	return getWorkspaceBySlug(slug);
});

async function refreshWorkspaceBoundQueries(): Promise<void> {
	await Promise.all([
		fetchWorkspaces().refresh(),
		fetchActiveWorkspace().refresh(),
		fetchWorkspaceSettings().refresh(),
		fetchWorkspaceStats().refresh(),
		fetchSidebarTree().refresh(),
		fetchHomePage().refresh(),
		fetchAllPageSummaries().refresh(),
		fetchAllTags().refresh(),
		fetchKnowledgeGraph().refresh(),
		fetchAssets().refresh(),
		fetchFolders().refresh(),
		fetchDrawings().refresh(),
		fetchPendingProposalCount().refresh()
	]);
}

export const switchWorkspaceCommand = command(switchWorkspaceSchema, async ({ slug }) => {
	await assertPermission('pages:read');
	const target = await getWorkspaceBySlug(slug);
	if (!target) {
		throw new Error(`Workspace "${slug}" does not exist`);
	}
	setActiveWorkspaceCookie(target.slug);
	await refreshWorkspaceBoundQueries();
	return target;
});

export const createWorkspaceCommand = command(createWorkspaceSchema, async (input) => {
	await assertPermission('workspaces:manage');
	const created = await createWorkspace(input);
	setActiveWorkspaceCookie(created.slug);
	await refreshWorkspaceBoundQueries();
	return created;
});

export const updateWorkspaceCommand = command(updateWorkspaceSchema, async (input) => {
	await assertPermission('workspaces:manage');
	const updated = await updateWorkspace(input);
	await refreshWorkspaceBoundQueries();
	return updated;
});

export const deleteWorkspaceCommand = command(deleteWorkspaceSchema, async ({ slug }) => {
	await assertPermission('workspaces:manage');
	const activeSlug = await resolveActiveWorkspaceSlug();
	const result = await deleteWorkspace(slug);
	if (activeSlug === slug) {
		setActiveWorkspaceCookie(DEFAULT_WORKSPACE_SLUG);
	}
	await refreshWorkspaceBoundQueries();
	return result;
});
