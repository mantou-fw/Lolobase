import { and, asc, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { PageLinkRef } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { withTx } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import { pageLinks, pages } from '../db/schema.js';
import {
	findWorkspaceScope,
	openWorkspaceScope,
	type WorkspaceExecutor
} from './workspace-scope.js';

export interface BrokenLinkRecord {
	sourcePageId: string;
	sourcePath: string;
	sourceTitle: string;
	targetPath: string;
}

function toDate(value?: string | Date): Date {
	if (!value) return new Date();
	const parsed = value instanceof Date ? value : new Date(value);
	return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/**
 * Low-level transactional rewrite of a page's outbound links. Resolved target
 * pages get target_page_id; unresolved paths still persist with target_slug so
 * broken links are queryable and become resolved when the target is created.
 */
export async function replaceOutboundLinksTx(
	executor: WorkspaceExecutor,
	workspaceId: string,
	sourcePageId: string,
	sourceSlug: string,
	targetPaths: string[],
	now: Date = new Date()
): Promise<void> {
	const uniquePaths = [
		...new Set(
			targetPaths.map((path) => path.trim()).filter((path) => path && path !== sourceSlug)
		)
	];

	const resolvedBySlug = new Map<string, string>();
	if (uniquePaths.length > 0) {
		const targets = await executor
			.select({ id: pages.id, slug: pages.slug })
			.from(pages)
			.where(and(eq(pages.workspaceId, workspaceId), inArray(pages.slug, uniquePaths)));
		for (const target of targets) {
			resolvedBySlug.set(target.slug, target.id);
		}
	}

	await executor
		.delete(pageLinks)
		.where(
			and(eq(pageLinks.workspaceId, workspaceId), eq(pageLinks.sourcePageId, sourcePageId))
		);

	if (uniquePaths.length === 0) return;

	await executor.insert(pageLinks).values(
		uniquePaths.map((targetPath) => ({
			workspaceId,
			sourcePageId,
			targetPageId: resolvedBySlug.get(targetPath) ?? null,
			targetSlug: targetPath,
			linkText: targetPath,
			createdAt: now
		}))
	);
}

/** Rewrites all outbound links (resolved + broken) for a page atomically. */
export async function replaceOutboundLinksForPage(input: {
	workspaceId: string;
	sourcePageId: string;
	/** Accepted for caller compatibility; the database slug is authoritative. */
	sourceSlug?: string;
	targetPaths: string[];
	now?: string;
}): Promise<void> {
	if (!isValidUuid(input.sourcePageId)) return;
	await getDb();
	const scope = await openWorkspaceScope(input.workspaceId);
	await withTx(async (tx) => {
		const [source] = await tx
			.select({ id: pages.id, slug: pages.slug })
			.from(pages)
			.where(
				and(eq(pages.workspaceId, scope.workspaceId), eq(pages.id, input.sourcePageId))
			)
			.limit(1);
		if (!source) throw new Error('Page not found');
		await replaceOutboundLinksTx(
			tx,
			scope.workspaceId,
			source.id,
			source.slug,
			input.targetPaths,
			toDate(input.now)
		);
	});
}

export async function reconnectInboundLinksToPage(
	targetPageId: string,
	targetPath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(targetPageId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	const [target] = await db
		.select({ id: pages.id })
		.from(pages)
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, targetPageId)))
		.limit(1);
	if (!target) return;
	await db
		.update(pageLinks)
		.set({ targetPageId })
		.where(
			and(
				eq(pageLinks.workspaceId, wsUuid),
				eq(pageLinks.targetSlug, targetPath),
				isNull(pageLinks.targetPageId)
			)
		);
}

export async function deleteLinksForPage(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(pageId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(pageLinks)
		.where(
			and(
				eq(pageLinks.workspaceId, wsUuid),
				or(eq(pageLinks.sourcePageId, pageId), eq(pageLinks.targetPageId, pageId))
			)
		);
}

export async function deleteLinksByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(pageLinks).where(eq(pageLinks.workspaceId, wsUuid));
}

/**
 * Compatibility helper for callers that only have resolved target UUIDs.
 * New code should use replaceOutboundLinksForPage so broken targets stay stored.
 */
export async function replaceOutboundLinks(
	sourcePageId: string,
	targetPageIds: string[],
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(sourcePageId)) return;
	await getDb();
	const scope = await openWorkspaceScope(workspaceId);
	const db = scope.db;
	const [source] = await db
		.select({ id: pages.id, slug: pages.slug })
		.from(pages)
		.where(and(eq(pages.workspaceId, scope.workspaceId), eq(pages.id, sourcePageId)))
		.limit(1);
	if (!source) return;

	const validTargetIds = targetPageIds.filter((id) => isValidUuid(id) && id !== sourcePageId);
	const targetPaths =
		validTargetIds.length > 0
			? (
					await db
						.select({ slug: pages.slug })
						.from(pages)
						.where(
							and(
								eq(pages.workspaceId, scope.workspaceId),
								inArray(pages.id, validTargetIds)
							)
						)
				).map((row) => row.slug)
			: [];

	await withTx(async (tx) => {
		await replaceOutboundLinksTx(tx, scope.workspaceId, source.id, source.slug, targetPaths);
	});
}

export async function createSingleLink(
	sourcePageId: string,
	targetPageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (sourcePageId === targetPageId) return;
	if (!isValidUuid(sourcePageId) || !isValidUuid(targetPageId)) return;
	await getDb();
	const scope = await openWorkspaceScope(workspaceId);
	const db = scope.db;
	const [source] = await db
		.select({ id: pages.id })
		.from(pages)
		.where(and(eq(pages.workspaceId, scope.workspaceId), eq(pages.id, sourcePageId)))
		.limit(1);
	if (!source) return;
	const [target] = await db
		.select({ id: pages.id, slug: pages.slug })
		.from(pages)
		.where(and(eq(pages.workspaceId, scope.workspaceId), eq(pages.id, targetPageId)))
		.limit(1);
	if (!target) return;

	await db
		.insert(pageLinks)
		.values({
			workspaceId: scope.workspaceId,
			sourcePageId,
			targetPageId: target.id,
			targetSlug: target.slug,
			linkText: target.slug,
			createdAt: new Date()
		})
		.onConflictDoUpdate({
			target: [pageLinks.sourcePageId, pageLinks.targetSlug],
			set: { targetPageId: target.id }
		});
}

export async function findOutboundLinks(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageLinkRef[]> {
	if (!isValidUuid(pageId)) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const target = alias(pages, 'target_page');
	const rows = await db
		.select({
			id: target.id,
			path: target.slug,
			title: target.title,
			description: target.description
		})
		.from(pageLinks)
		.innerJoin(
			target,
			and(eq(pageLinks.targetPageId, target.id), eq(target.workspaceId, wsUuid))
		)
		.where(
			and(
				eq(pageLinks.workspaceId, wsUuid),
				eq(pageLinks.sourcePageId, pageId),
				isNotNull(pageLinks.targetPageId)
			)
		)
		.orderBy(asc(target.slug), asc(target.id));
	return rows.map((row) => ({
		id: row.id,
		path: row.path,
		title: row.title ?? row.path,
		description: row.description ?? ''
	}));
}

export async function findBacklinks(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageLinkRef[]> {
	if (!isValidUuid(pageId)) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const source = alias(pages, 'source_page');
	const rows = await db
		.select({
			id: source.id,
			path: source.slug,
			title: source.title,
			description: source.description
		})
		.from(pageLinks)
		.innerJoin(
			source,
			and(eq(pageLinks.sourcePageId, source.id), eq(source.workspaceId, wsUuid))
		)
		.where(
			and(
				eq(pageLinks.workspaceId, wsUuid),
				eq(pageLinks.targetPageId, pageId),
				isNotNull(pageLinks.targetPageId)
			)
		)
		.orderBy(asc(source.slug), asc(source.id));
	return rows.map((row) => ({
		id: row.id,
		path: row.path,
		title: row.title ?? row.path,
		description: row.description ?? ''
	}));
}

export async function listAllGraphEdges(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<Array<{ sourcePath: string; targetPath: string }>> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const source = alias(pages, 'source_page');
	const target = alias(pages, 'target_page');
	const rows = await db
		.select({
			sourcePath: source.slug,
			targetPath: target.slug
		})
		.from(pageLinks)
		.innerJoin(
			source,
			and(eq(pageLinks.sourcePageId, source.id), eq(source.workspaceId, wsUuid))
		)
		.innerJoin(
			target,
			and(eq(pageLinks.targetPageId, target.id), eq(target.workspaceId, wsUuid))
		)
		.where(and(eq(pageLinks.workspaceId, wsUuid), isNotNull(pageLinks.targetPageId)));
	return rows;
}

/**
 * Returns broken internal links for a workspace: rows where target_page_id is
 * NULL (target path not yet created, or target page deleted -> ON DELETE SET NULL).
 */
export async function findBrokenLinksByWorkspace(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<BrokenLinkRecord[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const source = alias(pages, 'source_page');
	const rows = await db
		.select({
			sourcePageId: source.id,
			sourcePath: source.slug,
			sourceTitle: source.title,
			targetPath: pageLinks.targetSlug
		})
		.from(pageLinks)
		.innerJoin(
			source,
			and(eq(pageLinks.sourcePageId, source.id), eq(source.workspaceId, wsUuid))
		)
		.where(and(eq(pageLinks.workspaceId, wsUuid), isNull(pageLinks.targetPageId)))
		.orderBy(source.slug, pageLinks.targetSlug);
	return rows;
}
