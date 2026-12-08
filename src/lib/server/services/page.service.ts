import { estimateReadingTime } from '../../domain/format.js';
import { extractInternalLinks } from '../../domain/page/page-links.js';
import { buildPageTree } from '../../domain/page/page-tree.js';
import type { CreatePageInput, UpdatePageInput } from '../../domain/page/page.schema.js';
import type { PageDetail, PageSummary, TreeNode } from '../../domain/page/page.types.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { deleteCommentsByPageId } from '../repositories/comment.repo.js';
import { listFolders } from '../repositories/folder.repo.js';
import { findBacklinks, findOutboundLinks } from '../repositories/link.repo.js';
import {
	deletePageById,
	findAllPages,
	findPageByPath,
	insertPage,
	setPageLockedFlag,
	setPagePinnedFlag,
	toPageSummary,
	updatePageRecord,
	type PageRow
} from '../repositories/page.repo.js';
import { readWorkspaceSettings } from '../repositories/settings.repo.js';
import {
	deleteVersionsByPageId,
	getNextVersionNumber,
	insertPageVersion,
	listVersionsByPageId
} from '../repositories/version.repo.js';
import {
	reconnectInboundLinksToPath,
	removeAllLinksForPage,
	syncOutboundLinksForPage
} from './link.service.js';
import { renderMarkdownDocument } from './markdown.service.js';

async function hydratePageDetail(row: PageRow): Promise<PageDetail> {
	const rendered = renderMarkdownDocument(row.content);
	const reading = estimateReadingTime(row.content);
	const [versions, outboundLinks, backlinks] = await Promise.all([
		listVersionsByPageId(row.id),
		findOutboundLinks(row.id),
		findBacklinks(row.id)
	]);

	return {
		...toPageSummary(row),
		content: row.content,
		renderedHtml: rendered.html,
		toc: rendered.toc,
		wordCount: reading.words,
		readingTimeMinutes: reading.minutes,
		versionCount: versions.length,
		outboundLinks,
		backlinks
	};
}

export async function getPageDetailByPath(
	pagePath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageDetail | null> {
	const row = await findPageByPath(pagePath, workspaceId);
	if (!row) return null;
	return hydratePageDetail(row);
}

export async function getHomePageDetail(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ workspaceSlug: string; homePath: string; page: PageDetail | null }> {
	const settings = await readWorkspaceSettings(workspaceId);
	const page = await getPageDetailByPath(settings.homePath, workspaceId);
	return { workspaceSlug: workspaceId, homePath: settings.homePath, page };
}

export async function listPageSummaries(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageSummary[]> {
	const rows = await findAllPages(workspaceId);
	return rows.map(toPageSummary);
}

export async function getSidebarTree(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null
): Promise<TreeNode[]> {
	const [rows, folders, settings] = await Promise.all([
		findAllPages(workspaceId),
		listFolders(workspaceId),
		readWorkspaceSettings(workspaceId)
	]);
	let visible = settings.showDraftsInSidebar
		? rows
		: rows.filter((row) => row.publishState === 'published');
	if (role) {
		visible = visible.filter((row) => canAccessPage(role, 'pages:read', row.path));
	}
	return buildPageTree(visible.map(toPageSummary), folders);
}

export async function createPage(
	input: CreatePageInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageDetail> {
	const existing = await findPageByPath(input.path, workspaceId);
	if (existing) {
		throw new Error(`A page already exists at "${input.path}" in this workspace`);
	}

	const now = new Date().toISOString();
	const outboundTargets = extractInternalLinks(input.content);
	const created = await insertPage({
		workspaceId,
		path: input.path,
		title: input.title,
		description: input.description,
		icon: input.icon,
		content: input.content,
		tags: input.tags,
		publishState: input.publishState,
		outboundTargets,
		now
	});

	await insertPageVersion({
		workspaceId,
		pageId: created.id,
		versionNumber: 1,
		action: 'created',
		path: created.path,
		title: created.title,
		description: created.description,
		content: created.content,
		tags: created.tags,
		reason: input.reason || 'Initial version',
		createdAt: now
	});

	await syncOutboundLinksForPage(created.id, outboundTargets, workspaceId);
	await reconnectInboundLinksToPath(created.id, created.path, workspaceId);
	return hydratePageDetail(created);
}

export async function updatePage(
	input: UpdatePageInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageDetail> {
	const existing = await findPageByPath(input.currentPath, workspaceId);
	if (!existing) {
		throw new Error(`Page not found at "${input.currentPath}"`);
	}
	if (existing.isLocked) {
		throw new Error('This page is locked for editing');
	}

	const isMoved = input.path !== input.currentPath;
	if (isMoved) {
		const collision = await findPageByPath(input.path, workspaceId);
		if (collision) {
			throw new Error(`Cannot move: a page already exists at "${input.path}"`);
		}
	}

	const now = new Date().toISOString();
	const outboundTargets = extractInternalLinks(input.content);
	const updated = await updatePageRecord({
		id: existing.id,
		path: input.path,
		title: input.title,
		description: input.description,
		icon: input.icon,
		content: input.content,
		tags: input.tags,
		publishState: input.publishState,
		outboundTargets,
		now
	});

	const nextVersion = await getNextVersionNumber(updated.id);
	await insertPageVersion({
		workspaceId,
		pageId: updated.id,
		versionNumber: nextVersion,
		action: isMoved ? 'moved' : 'updated',
		path: updated.path,
		title: updated.title,
		description: updated.description,
		content: updated.content,
		tags: updated.tags,
		reason: input.reason || (isMoved ? `Moved from ${input.currentPath}` : 'Updated content'),
		createdAt: now
	});

	await syncOutboundLinksForPage(updated.id, outboundTargets, workspaceId);
	if (isMoved) {
		await reconnectInboundLinksToPath(updated.id, updated.path, workspaceId);
	}
	return hydratePageDetail(updated);
}

export async function movePagePath(
	fromPath: string,
	toPath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageDetail> {
	const existing = await findPageByPath(fromPath, workspaceId);
	if (!existing) {
		throw new Error(`Page not found at "${fromPath}"`);
	}
	return updatePage(
		{
			currentPath: fromPath,
			path: toPath,
			title: existing.title,
			description: existing.description,
			icon: existing.icon,
			content: existing.content,
			tags: existing.tags,
			publishState: existing.publishState,
			reason: `Moved from ${fromPath} to ${toPath}`
		},
		workspaceId
	);
}

export async function togglePagePinned(
	pagePath: string,
	isPinned: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageSummary> {
	const existing = await findPageByPath(pagePath, workspaceId);
	if (!existing) throw new Error(`Page not found at "${pagePath}"`);
	const updated = await setPagePinnedFlag(existing.id, isPinned);
	return toPageSummary(updated);
}

export async function togglePageLocked(
	pagePath: string,
	isLocked: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageSummary> {
	const existing = await findPageByPath(pagePath, workspaceId);
	if (!existing) throw new Error(`Page not found at "${pagePath}"`);
	const updated = await setPageLockedFlag(existing.id, isLocked);
	return toPageSummary(updated);
}

export async function deletePage(
	pagePath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedPath: string }> {
	const existing = await findPageByPath(pagePath, workspaceId);
	if (!existing) throw new Error(`Page not found at "${pagePath}"`);
	if (existing.isLocked) throw new Error('Unlock the page before deleting it');

	await removeAllLinksForPage(existing.id);
	await deleteCommentsByPageId(existing.id);
	await deleteVersionsByPageId(existing.id);
	await deletePageById(existing.id);
	return { deletedPath: pagePath };
}
