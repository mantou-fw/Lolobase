import { estimateReadingTime } from '../../domain/format.js';
import { extractInternalLinks } from '../../domain/page/page-links.js';
import { buildPageTree } from '../../domain/page/page-tree.js';
import type { CreatePageInput, UpdatePageInput } from '../../domain/page/page.schema.js';
import type { PageDetail, PageSummary, TreeNode } from '../../domain/page/page.types.js';
import { canRead, canViewPage, type Reader } from '../../domain/page/page-access.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { deleteCommentsByPageId } from '../repositories/comment.repo.js';
import { listFolders } from '../repositories/folder.repo.js';
import { findBacklinks, findOutboundLinks } from '../repositories/link.repo.js';
import {
	deletePageById,
	findAllPages,
	findPageByPath,
	findPagesByPaths,
	insertPage,
	setPageLockedFlag,
	setPagePinnedFlag,
	toPageSummary,
	updatePageRecord,
	type PageRow
} from '../repositories/page.repo.js';
import { readWorkspaceSettings } from '../repositories/settings.repo.js';
import { listVersionsByPageId } from '../repositories/version.repo.js';
import { getWorkspaceDocsSnippetMap } from './docs-snippet.service.js';
import { renderMarkdownDocument } from './markdown.service.js';

async function hydratePageDetail(
	row: PageRow,
	role?: RbacRole | null,
	reader?: Reader
): Promise<PageDetail> {
	const reading = estimateReadingTime(row.content);
	const [versions, rawOutboundLinks, rawBacklinks, snippets] = await Promise.all([
		listVersionsByPageId(row.id, row.workspaceId),
		findOutboundLinks(row.id, row.workspaceId),
		findBacklinks(row.id, row.workspaceId),
		getWorkspaceDocsSnippetMap(row.workspaceId)
	]);
	const rendered = renderMarkdownDocument(row.content, { snippets });

	let outboundLinks = rawOutboundLinks;
	let backlinks = rawBacklinks;
	if (role || reader) {
		const allRefs = [...rawOutboundLinks, ...rawBacklinks];
		const refPaths = [...new Set(allRefs.map((ref) => ref.path))];
		const refRows = await findPagesByPaths(refPaths, row.workspaceId);
		const accessiblePaths = new Set(
			refRows
				.filter((refRow) => (reader ? canRead(reader, refRow) : canViewPage(role, refRow)))
				.map((refRow) => refRow.path)
		);
		outboundLinks = rawOutboundLinks.filter((ref) => accessiblePaths.has(ref.path));
		backlinks = rawBacklinks.filter((ref) => accessiblePaths.has(ref.path));
	}

	return {
		...toPageSummary(row),
		workspaceSlug: row.workspaceId,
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
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null,
	reader?: Reader
): Promise<PageDetail | null> {
	const row = await findPageByPath(pagePath, workspaceId);
	if (!row) return null;
	if (!(reader ? canRead(reader, row) : canViewPage(role, row))) return null;
	return hydratePageDetail(row, role, reader);
}

export async function getHomePageDetail(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null,
	reader?: Reader
): Promise<{ workspaceSlug: string; homePath: string; page: PageDetail | null }> {
	const settings = await readWorkspaceSettings(workspaceId);
	const page = await getPageDetailByPath(settings.homePath, workspaceId, role, reader);
	return { workspaceSlug: workspaceId, homePath: settings.homePath, page };
}

export async function listPageSummaries(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null,
	reader?: Reader
): Promise<PageSummary[]> {
	const rows = await findAllPages(workspaceId);
	return rows
		.filter((row) => (reader ? canRead(reader, row) : canViewPage(role, row)))
		.map(toPageSummary);
}

export async function getSidebarTree(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null,
	reader?: Reader
): Promise<TreeNode[]> {
	const [rows, folders, settings] = await Promise.all([
		findAllPages(workspaceId),
		listFolders(workspaceId),
		readWorkspaceSettings(workspaceId)
	]);
	let visible = settings.showDraftsInSidebar
		? rows
		: rows.filter((row) => row.publishState === 'published');
	visible = visible.filter((row) => (reader ? canRead(reader, row) : canViewPage(role, row)));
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
		now,
		reason: input.reason || 'Initial version'
	});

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
		workspaceId,
		id: existing.id,
		path: input.path,
		title: input.title,
		description: input.description,
		icon: input.icon,
		content: input.content,
		tags: input.tags,
		publishState: input.publishState,
		outboundTargets,
		now,
		action: isMoved ? 'moved' : 'updated',
		reason: input.reason || (isMoved ? `Moved from ${input.currentPath}` : 'Updated content')
	});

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
	const updated = await setPagePinnedFlag(existing.id, isPinned, workspaceId);
	return toPageSummary(updated);
}

export async function togglePageLocked(
	pagePath: string,
	isLocked: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageSummary> {
	const existing = await findPageByPath(pagePath, workspaceId);
	if (!existing) throw new Error(`Page not found at "${pagePath}"`);
	const updated = await setPageLockedFlag(existing.id, isLocked, workspaceId);
	return toPageSummary(updated);
}

export async function deletePage(
	pagePath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedPath: string }> {
	const existing = await findPageByPath(pagePath, workspaceId);
	if (!existing) throw new Error(`Page not found at "${pagePath}"`);
	if (existing.isLocked) throw new Error('Unlock the page before deleting it');

	// PG cascades outbound links, versions, tags; inbound links become broken
	// via page_links.target_page_id ON DELETE SET NULL.
	await deleteCommentsByPageId(existing.id, workspaceId);
	await deletePageById(existing.id, workspaceId);
	return { deletedPath: pagePath };
}
