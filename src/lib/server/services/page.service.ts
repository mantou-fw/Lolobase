import { createHash } from 'node:crypto';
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
import { findWorkspaceTenantScopeBySlug } from '../repositories/workspace.repo.js';
import { enqueueJob } from '../jobs/queue.js';
import { getWorkspaceDocsSnippetMap } from './docs-snippet.service.js';
import { renderMarkdownDocument } from './markdown.service.js';

type ReaderReindexReason = 'page.created' | 'page.updated' | 'page.deleted';

function readerReindexSingletonKey(workspaceId: string, pagePath: string): string {
	const digest = createHash('sha256').update(pagePath).digest('hex').slice(0, 24);
	return `reader-reindex:${workspaceId}:${digest}`;
}

/**
 * Best-effort enqueue of the `reader.reindex` worker for page paths affected by
 * a publish/update/delete. Duplicate queued entries for the same page collapse
 * via singletonKey, and a queue failure never fails the page write: the worker
 * is idempotent and a later page change re-enqueues.
 */
async function enqueueReaderReindex(
	workspaceSlug: string,
	pagePaths: string[],
	reason: ReaderReindexReason
): Promise<void> {
	const paths = [...new Set(pagePaths.filter((pagePath) => typeof pagePath === 'string' && pagePath))];
	if (paths.length === 0) return;
	try {
		const scope = await findWorkspaceTenantScopeBySlug(workspaceSlug);
		if (!scope) return;
		for (const pagePath of paths) {
			await enqueueJob(
				'reader.reindex',
				{
					orgId: scope.organizationId,
					workspaceId: scope.workspaceId,
					pagePaths: [pagePath],
					reason
				},
				{ singletonKey: readerReindexSingletonKey(scope.workspaceId, pagePath) }
			);
		}
	} catch (error) {
		console.error(
			JSON.stringify({
				component: 'page-service',
				event: 'reader.reindex.enqueue_failed',
				workspaceSlug,
				error: error instanceof Error ? error.message : String(error)
			})
		);
	}
}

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

	if (created.publishState === 'published') {
		await enqueueReaderReindex(workspaceId, [created.path], 'page.created');
	}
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

	// Reindex the new path on publish/update and the old path when a page was
	// unpublished or moved so stale chunks are pruned.
	if (existing.publishState === 'published' || updated.publishState === 'published') {
		await enqueueReaderReindex(
			workspaceId,
			isMoved ? [existing.path, updated.path] : [updated.path],
			'page.updated'
		);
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
	if (existing.publishState === 'published') {
		await enqueueReaderReindex(workspaceId, [existing.path], 'page.deleted');
	}
	return { deletedPath: pagePath };
}
