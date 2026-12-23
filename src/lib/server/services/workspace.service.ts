import type {
	CreateWorkspaceInput,
	UpdateWorkspaceInput
} from '../../domain/workspace/workspace.schema.js';
import {
	DEFAULT_WORKSPACE_SLUG,
	type WorkspaceSummary,
	type WorkspaceWithCounts
} from '../../domain/workspace/workspace.types.js';
import { deleteProposalsByWorkspace } from '../repositories/approval.repo.js';
import {
	countAssetsByWorkspace,
	deleteAssetsByWorkspace,
	listAssets
} from '../repositories/asset.repo.js';
import { deleteCommentsByWorkspace } from '../repositories/comment.repo.js';
import { deleteDrawingsByWorkspace } from '../repositories/drawing.repo.js';
import { deleteFoldersByWorkspace } from '../repositories/folder.repo.js';
import { deleteKanbanByWorkspace } from '../repositories/kanban.repo.js';
import { deleteLinksByWorkspace } from '../repositories/link.repo.js';
import { deleteMcpTokensByWorkspace } from '../repositories/mcp-token.repo.js';
import { deleteNotesByWorkspace } from '../repositories/note.repo.js';
import { countPagesByWorkspace, deletePagesByWorkspace } from '../repositories/page.repo.js';
import { deleteVersionsByWorkspace } from '../repositories/version.repo.js';
import {
	deleteWorkspaceById,
	findWorkspaceBySlug,
	insertWorkspace,
	listAllWorkspaces,
	listWorkspacesByUser,
	updateWorkspaceRecord
} from '../repositories/workspace.repo.js';
import { upsertWorkspaceMember } from '../repositories/membership.repo.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import { enqueueJob } from '../jobs/queue.js';
import { withTx } from '../db/client.js';
import { getTenantContext } from '../db/tenant-context.js';
import { createPage } from './page.service.js';

function buildStarterWelcomeMarkdown(name: string, slug: string): string {
	return `# Welcome to ${name}

This is the home page for the **${name}** workspace (\`/w/${slug}\`).

## Getting Started

- Create new path-routed pages using the **New Page** button in the sidebar.
- Connect pages with \`[[path/to/page]]\` WikiLinks to build this workspace's Knowledge Graph.
- Switch between workspaces anytime from the sidebar switcher or [Manage Workspaces](/_workspaces).
`;
}

export async function listWorkspacesWithCounts(): Promise<WorkspaceWithCounts[]> {
	const [workspaces, pageCounts, assetCounts] = await Promise.all([
		listAllWorkspaces(),
		countPagesByWorkspace(),
		countAssetsByWorkspace()
	]);

	return workspaces.map((ws) => ({
		...ws,
		pageCount: pageCounts.get(ws.slug) ?? 0,
		assetCount: assetCounts.get(ws.slug) ?? 0
	}));
}

export async function listWorkspacesWithCountsForUser(
	userId: string
): Promise<WorkspaceWithCounts[]> {
	const [workspaces, pageCounts, assetCounts] = await Promise.all([
		listWorkspacesByUser(userId),
		countPagesByWorkspace(),
		countAssetsByWorkspace()
	]);

	return workspaces.map((ws) => ({
		...ws,
		pageCount: pageCounts.get(ws.slug) ?? 0,
		assetCount: assetCounts.get(ws.slug) ?? 0
	}));
}

export async function getWorkspaceBySlug(slug: string): Promise<WorkspaceSummary | null> {
	return findWorkspaceBySlug(slug);
}

export async function getWorkspaceOrDefault(slug: string): Promise<WorkspaceSummary> {
	const found = await findWorkspaceBySlug(slug);
	if (found) return found;
	const fallback = await findWorkspaceBySlug(DEFAULT_WORKSPACE_SLUG);
	if (!fallback) throw new Error('Default workspace is unavailable');
	return fallback;
}

export async function createWorkspace(
	input: CreateWorkspaceInput,
	creatorId?: string
): Promise<WorkspaceSummary> {
	const existing = await findWorkspaceBySlug(input.slug);
	if (existing) {
		throw new Error(`Workspace "${input.slug}" already exists`);
	}

	const now = new Date().toISOString();
	const created = await insertWorkspace({
		slug: input.slug,
		name: input.name,
		description: input.description,
		icon: input.icon || '📚',
		homePath: input.homePath,
		showDraftsInSidebar: true,
		isDefault: false,
		sourceOfTruth: input.sourceOfTruth ?? 'database',
		now
	});

	if (creatorId) {
		// The creator becomes the workspace admin/owner so the new tenant is not orphaned.
		await upsertWorkspaceMember({
			workspaceId: created.id,
			userId: creatorId,
			roleSlug: 'admin',
			now
		});
	}

	if (input.seedStarterPage) {
		await createPage(
			{
				path: created.homePath,
				title: `Welcome to ${created.name}`,
				description: created.description || `Home page for ${created.name}`,
				icon: created.icon,
				content: buildStarterWelcomeMarkdown(created.name, created.slug),
				tags: ['welcome'],
				publishState: 'published',
				reason: 'Workspace created'
			},
			created.slug
		);
	}

	return created;
}

export async function updateWorkspace(input: UpdateWorkspaceInput): Promise<WorkspaceSummary> {
	const existing = await findWorkspaceBySlug(input.slug);
	if (!existing) {
		throw new Error(`Workspace "${input.slug}" not found`);
	}

	return updateWorkspaceRecord({
		id: existing.id,
		name: input.name,
		description: input.description,
		icon: input.icon || existing.icon,
		homePath: input.homePath,
		showDraftsInSidebar: input.showDraftsInSidebar,
		requireApprovalForEdits: input.requireApprovalForEdits,
		...(input.sourceOfTruth !== undefined ? { sourceOfTruth: input.sourceOfTruth } : {}),
		now: new Date().toISOString()
	});
}

export async function deleteWorkspace(slug: string): Promise<{ deletedSlug: string }> {
	const execute = async (): Promise<{ deletedSlug: string }> => {
		const existing = await findWorkspaceBySlug(slug);
		if (!existing) {
			throw new Error(`Workspace "${slug}" not found`);
		}
		// Only the org-scoped is_default flag protects a workspace; duplicate
		// slugs named 'default' in other organizations remain deletable.
		if (existing.isDefault) {
			throw new Error('The default workspace cannot be deleted');
		}

		// Enqueue object cleanup before the DB cascade removes asset rows; the job
		// payload carries the object key/driver so cleanup still works afterward.
		const assets = await listAssets(existing.slug);
		for (const asset of assets) {
			await enqueueJob('asset.delete', {
				orgId: asset.organizationId || DEFAULT_ORGANIZATION_ID,
				workspaceId: existing.id,
				assetId: asset.id,
				objectKey: asset.objectKey,
				driver: asset.driver
			}).catch((error) => {
				console.error(
					JSON.stringify({
						component: 'assets',
						event: 'workspace_delete_cleanup_enqueue_failed',
						workspaceSlug: existing.slug,
						assetId: asset.id,
						error: error instanceof Error ? error.message : String(error)
					})
				);
			});
		}

		await deleteLinksByWorkspace(existing.slug);
		await deleteCommentsByWorkspace(existing.slug);
		await deleteProposalsByWorkspace(existing.slug);
		await deleteDrawingsByWorkspace(existing.slug);
		await deleteNotesByWorkspace(existing.slug);
		await deleteKanbanByWorkspace(existing.slug);
		await deleteFoldersByWorkspace(existing.slug);
		await deleteMcpTokensByWorkspace(existing.slug);
		await deleteVersionsByWorkspace(existing.slug);
		await deletePagesByWorkspace(existing.slug);
		await deleteAssetsByWorkspace(existing.slug);
		await deleteWorkspaceById(existing.id);

		return { deletedSlug: existing.slug };
	};
	return getTenantContext()?.orgId ? withTx(execute) : execute();
}
