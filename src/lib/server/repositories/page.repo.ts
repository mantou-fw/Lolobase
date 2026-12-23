import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { normalizeSegment } from '../../domain/page/page-path.js';
import { anonymousReader, canRead } from '../../domain/page/page-access.js';
import type {
	PageSummary,
	PublishState,
	VersionAction
} from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { withTx, type DbTransaction } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import {
	pageLinks,
	pages,
	pageTags,
	pageVersions,
	tags,
	workspaces,
	type PageFrontmatter,
	type PageRow as PageTableRow,
	type PageVisibility
} from '../db/schema.js';
import { replaceOutboundLinksTx } from './link.repo.js';
import {
	findWorkspaceScope,
	openWorkspaceScope,
	requireWorkspaceIdBySlug,
	type WorkspaceExecutor
} from './workspace-scope.js';

export interface PageRow extends PageSummary {
	workspaceId: string;
	organizationId?: string;
	content: string;
	visibility: PageVisibility;
	frontmatter: PageFrontmatter;
	outboundTargets: string[];
}

export interface CreatePageRecordInput {
	workspaceId: string;
	path: string;
	title: string;
	description: string;
	icon: string;
	content: string;
	tags: string[];
	publishState: PublishState;
	outboundTargets: string[];
	now: string;
	/** Optional reason stored with the automatically-created v1 version. */
	reason?: string;
	visibility?: PageVisibility;
	frontmatter?: PageFrontmatter;
}

export interface UpdatePageRecordInput {
	workspaceId: string;
	id: string;
	path: string;
	title: string;
	description: string;
	icon: string;
	content: string;
	tags: string[];
	publishState: PublishState;
	outboundTargets: string[];
	now: string;
	/** Version metadata; updatePageRecord writes the version atomically. */
	action?: VersionAction;
	reason?: string;
	versionNumber?: number;
	visibility?: PageVisibility;
	frontmatter?: PageFrontmatter;
}

function toDate(value: string | Date): Date {
	const parsed = value instanceof Date ? value : new Date(value);
	return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function normalizeTags(tags: string[]): string[] {
	const unique = new Set<string>();
	for (const tag of tags) {
		const normalized = normalizeSegment(tag);
		if (normalized) unique.add(normalized);
	}
	return [...unique].slice(0, 20);
}

async function syncPageTagsTx(
	executor: WorkspaceExecutor,
	workspaceId: string,
	pageId: string,
	normalizedTags: string[],
	now: Date
): Promise<void> {
	await executor
		.delete(pageTags)
		.where(and(eq(pageTags.workspaceId, workspaceId), eq(pageTags.pageId, pageId)));

	for (const tagName of normalizedTags) {
		const tagSlug = normalizeSegment(tagName);
		if (!tagSlug) continue;
		const [tagRow] = await executor
			.insert(tags)
			.values({
				workspaceId,
				name: tagName,
				slug: tagSlug,
				createdAt: now
			})
			.onConflictDoUpdate({
				target: [tags.workspaceId, tags.slug],
				set: { name: tagName }
			})
			.returning({ id: tags.id });
		if (!tagRow) continue;
		await executor
			.insert(pageTags)
			.values({
				workspaceId,
				pageId,
				tagId: tagRow.id,
				createdAt: now
			})
			.onConflictDoNothing({ target: [pageTags.pageId, pageTags.tagId] });
	}
}

async function nextVersionNumberTx(
	executor: WorkspaceExecutor,
	workspaceId: string,
	pageId: string
): Promise<number> {
	const [row] = await executor
		.select({ maxVersion: sql<number>`coalesce(max(${pageVersions.versionNumber}), 0)::int` })
		.from(pageVersions)
		.where(
			and(eq(pageVersions.workspaceId, workspaceId), eq(pageVersions.pageId, pageId))
		);
	return Number(row?.maxVersion ?? 0) + 1;
}

async function hydratePageRows(
	executor: WorkspaceExecutor,
	rows: PageTableRow[],
	workspaceId: string,
	workspaceSlug: string
): Promise<PageRow[]> {
	if (rows.length === 0) return [];
	const pageIds = rows.map((row) => row.id);

	const [tagRows, linkRows] = await Promise.all([
		executor
			.select({ pageId: pageTags.pageId, name: tags.name })
			.from(pageTags)
			.innerJoin(
				tags,
				and(eq(pageTags.tagId, tags.id), eq(tags.workspaceId, workspaceId))
			)
			.where(
				and(eq(pageTags.workspaceId, workspaceId), inArray(pageTags.pageId, pageIds))
			)
			.orderBy(asc(tags.name)),
		executor
			.select({
				sourcePageId: pageLinks.sourcePageId,
				targetSlug: pageLinks.targetSlug
			})
			.from(pageLinks)
			.where(
				and(
					eq(pageLinks.workspaceId, workspaceId),
					inArray(pageLinks.sourcePageId, pageIds)
				)
			)
			.orderBy(asc(pageLinks.createdAt), asc(pageLinks.targetSlug))
	]);

	const tagsByPage = new Map<string, string[]>();
	for (const row of tagRows) {
		const list = tagsByPage.get(row.pageId) ?? [];
		if (!list.includes(row.name)) list.push(row.name);
		tagsByPage.set(row.pageId, list);
	}
	const outboundByPage = new Map<string, string[]>();
	for (const row of linkRows) {
		const list = outboundByPage.get(row.sourcePageId) ?? [];
		if (!list.includes(row.targetSlug)) list.push(row.targetSlug);
		outboundByPage.set(row.sourcePageId, list);
	}

	return rows.map((row) => ({
		id: row.id,
		workspaceId: workspaceSlug,
		organizationId: row.organizationId ?? undefined,
		path: row.slug,
		title: row.title,
		description: row.description ?? '',
		icon: row.icon ?? '',
		content: row.content ?? '',
		tags: tagsByPage.get(row.id) ?? [],
		publishState: row.status === 'draft' ? 'draft' : 'published',
		visibility: row.visibility,
		frontmatter:
			row.frontmatter && typeof row.frontmatter === 'object' && !Array.isArray(row.frontmatter)
				? row.frontmatter
				: {},
		isPinned: row.isPinned,
		isLocked: row.isLocked,
		outboundTargets: outboundByPage.get(row.id) ?? [],
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	}));
}

export function toPageSummary(row: PageRow): PageSummary {
	return {
		id: row.id,
		path: row.path,
		title: row.title,
		description: row.description,
		icon: row.icon,
		tags: row.tags,
		publishState: row.publishState,
		isPinned: row.isPinned,
		isLocked: row.isLocked,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

export async function findPageByPath(
	pagePath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageRow | null> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const rows = await db
		.select()
		.from(pages)
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.slug, pagePath)))
		.limit(1);
	const hydrated = await hydratePageRows(db, rows, wsUuid, workspaceId);
	return hydrated[0] ?? null;
}

export async function findPageById(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageRow | null> {
	if (!isValidUuid(pageId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const rows = await db
		.select()
		.from(pages)
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, pageId)))
		.limit(1);
	const hydrated = await hydratePageRows(db, rows, wsUuid, workspaceId);
	return hydrated[0] ?? null;
}

export async function findAllPages(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageRow[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(pages)
		.where(eq(pages.workspaceId, wsUuid))
		.orderBy(desc(pages.isPinned), desc(pages.updatedAt));
	return hydratePageRows(db, rows, wsUuid, workspaceId);
}

export interface PublicPageRecord {
	id: string;
	path: string;
	title: string;
	description: string;
	icon: string;
	content: string;
	updatedAt: string;
	/** Safe OpenAPI source reference extracted from page frontmatter (optional). */
	openapi: string | null;
}

export interface PublicPageSummaryRecord {
	id: string;
	path: string;
	title: string;
	description: string;
	icon: string;
	updatedAt: string;
	openapi: string | null;
}

export interface PublicPageWithWorkspace extends PublicPageRecord {
	workspaceSlug: string;
	workspaceName: string;
	docsManifest: unknown;
}

/**
 * Public documentation read model: only visibility='public' rows in a single
 * workspace, and only fields safe to expose to unauthenticated callers.
 */
export async function listPublicPages(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicPageRecord[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select({
			id: pages.id,
			path: pages.slug,
			title: pages.title,
			description: pages.description,
			icon: pages.icon,
			content: pages.content,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId,
			updatedAt: pages.updatedAt,
			openapi: sql<string | null>`${pages.frontmatter} ->> 'openapi'`
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published')
			)
		)
		.orderBy(asc(pages.slug));
	return rows
		.filter((row) =>
			canRead(anonymousReader(), {
				path: row.path,
				visibility: row.visibility,
				publishState: row.status,
				workspaceId: row.workspaceId,
				organizationId: row.organizationId ?? undefined
			})
		)
		.map((row) => ({
			id: row.id,
			path: row.path,
			title: row.title,
			description: row.description ?? '',
			icon: row.icon ?? '',
			content: row.content ?? '',
			updatedAt: row.updatedAt.toISOString(),
			openapi: row.openapi ?? null
		}));
}

/**
 * Public documentation lightweight navigation/summary read model: never
 * selects `pages.content` (used by shell/sidebar/TOC/version resolution).
 */
export async function listPublicPageSummaries(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicPageSummaryRecord[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select({
			id: pages.id,
			path: pages.slug,
			title: pages.title,
			description: pages.description,
			icon: pages.icon,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId,
			updatedAt: pages.updatedAt,
			openapi: sql<string | null>`${pages.frontmatter} ->> 'openapi'`
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published')
			)
		)
		.orderBy(asc(pages.slug));
	return rows
		.filter((row) =>
			canRead(anonymousReader(), {
				path: row.path,
				visibility: row.visibility,
				publishState: row.status,
				workspaceId: row.workspaceId,
				organizationId: row.organizationId ?? undefined
			})
		)
		.map((row) => ({
			id: row.id,
			path: row.path,
			title: row.title,
			description: row.description ?? '',
			icon: row.icon ?? '',
			updatedAt: row.updatedAt.toISOString(),
			openapi: row.openapi ?? null
		}));
}

export async function findPublicPageSummaryByPath(
	pagePath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicPageSummaryRecord | null> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select({
			id: pages.id,
			path: pages.slug,
			title: pages.title,
			description: pages.description,
			icon: pages.icon,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId,
			updatedAt: pages.updatedAt,
			openapi: sql<string | null>`${pages.frontmatter} ->> 'openapi'`
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published'),
				eq(pages.slug, pagePath)
			)
		)
		.limit(1);
	if (!row) return null;
	if (
		!canRead(anonymousReader(), {
			path: row.path,
			visibility: row.visibility,
			publishState: row.status,
			workspaceId: row.workspaceId,
			organizationId: row.organizationId ?? undefined
		})
	) {
		return null;
	}
	return {
		id: row.id,
		path: row.path,
		title: row.title,
		description: row.description ?? '',
		icon: row.icon ?? '',
		updatedAt: row.updatedAt.toISOString(),
		openapi: row.openapi ?? null
	};
}

/**
 * Public documentation single-page read model. Non-public, missing, or
 * cross-workspace pages all resolve to null so callers can return a uniform 404.
 */
export async function findPublicPageByPath(
	pagePath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicPageRecord | null> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select({
			id: pages.id,
			path: pages.slug,
			title: pages.title,
			description: pages.description,
			icon: pages.icon,
			content: pages.content,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId,
			updatedAt: pages.updatedAt,
			openapi: sql<string | null>`${pages.frontmatter} ->> 'openapi'`
		})
		.from(pages)
		.where(
			and(
				eq(pages.workspaceId, wsUuid),
				eq(pages.visibility, 'public'),
				eq(pages.status, 'published'),
				eq(pages.slug, pagePath)
			)
		)
		.limit(1);
	if (!row) return null;
	if (
		!canRead(anonymousReader(), {
			path: row.path,
			visibility: row.visibility,
			publishState: row.status,
			workspaceId: row.workspaceId,
			organizationId: row.organizationId ?? undefined
		})
	) {
		return null;
	}
	return {
		id: row.id,
		path: row.path,
		title: row.title,
		description: row.description ?? '',
		icon: row.icon ?? '',
		content: row.content ?? '',
		updatedAt: row.updatedAt.toISOString(),
		openapi: row.openapi ?? null
	};
}

/**
 * Cross-workspace public documentation catalog used for sitemap generation.
 * Still restricted to visibility=public, status=published rows and safe fields.
 */
export async function listAllPublicPagesWithWorkspace(): Promise<PublicPageWithWorkspace[]> {
	const db = await getDb();
	const rows = await db
		.select({
			workspaceSlug: workspaces.slug,
			workspaceName: workspaces.name,
			docsManifest: workspaces.docsManifest,
			id: pages.id,
			path: pages.slug,
			title: pages.title,
			description: pages.description,
			icon: pages.icon,
			visibility: pages.visibility,
			status: pages.status,
			workspaceId: pages.workspaceId,
			organizationId: pages.organizationId,
			updatedAt: pages.updatedAt,
			openapi: sql<string | null>`${pages.frontmatter} ->> 'openapi'`
		})
		.from(pages)
		.innerJoin(workspaces, eq(pages.workspaceId, workspaces.id))
		.where(and(eq(pages.visibility, 'public'), eq(pages.status, 'published')))
		.orderBy(asc(workspaces.slug), asc(pages.slug));
	return rows
		.filter((row) =>
			canRead(anonymousReader(), {
				path: row.path,
				visibility: row.visibility,
				publishState: row.status,
				workspaceId: row.workspaceId,
				workspaceSlug: row.workspaceSlug,
				organizationId: row.organizationId ?? undefined
			})
		)
		.map((row) => ({
		workspaceSlug: row.workspaceSlug,
		workspaceName: row.workspaceName,
		docsManifest: row.docsManifest,
		id: row.id,
		path: row.path,
		title: row.title,
		description: row.description ?? '',
		icon: row.icon ?? '',
		content: '',
		updatedAt: row.updatedAt.toISOString(),
		openapi: row.openapi ?? null
	}));
}

export async function countPagesByWorkspace(): Promise<Map<string, number>> {
	const db = await getDb();
	const rows = await db
		.select({ slug: workspaces.slug, count: sql<number>`count(${pages.id})::int` })
		.from(pages)
		.innerJoin(workspaces, eq(pages.workspaceId, workspaces.id))
		.groupBy(workspaces.slug);
	const counts = new Map<string, number>();
	for (const row of rows) {
		counts.set(row.slug, Number(row.count));
	}
	return counts;
}

export async function findPagesByPaths(
	paths: string[],
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageRow[]> {
	if (paths.length === 0) return [];
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(pages)
		.where(and(eq(pages.workspaceId, wsUuid), inArray(pages.slug, paths)));
	return hydratePageRows(db, rows, wsUuid, workspaceId);
}

/**
 * Inserts the page, normalized tags, initial version, outbound links, and
 * inbound resolution inside a caller-owned transaction.
 */
export async function insertPageRecordTx(
	tx: DbTransaction,
	input: CreatePageRecordInput
): Promise<PageRow> {
	const now = toDate(input.now);
	const normalizedTags = normalizeTags(input.tags);
	const wsUuid = await requireWorkspaceIdBySlug(tx, input.workspaceId);
	const [created] = await tx
		.insert(pages)
		.values({
			workspaceId: wsUuid,
			slug: input.path,
			title: input.title,
			description: input.description,
			icon: input.icon,
			content: input.content,
			status: input.publishState,
			visibility: input.visibility ?? 'workspace',
			frontmatter: { ...input.frontmatter, tags: normalizedTags },
			createdAt: now,
			updatedAt: now
		})
		.returning();

	if (!created) throw new Error('Failed to create page record');

	await syncPageTagsTx(tx, wsUuid, created.id, normalizedTags, now);
	await tx.insert(pageVersions).values({
		workspaceId: wsUuid,
		pageId: created.id,
		versionNumber: 1,
		action: 'created',
		slug: created.slug,
		title: created.title,
		description: created.description,
		content: created.content,
		tags: normalizedTags,
		frontmatter: { ...created.frontmatter, tags: normalizedTags },
		reason: input.reason || 'Initial version',
		createdAt: now
	});
	await replaceOutboundLinksTx(tx, wsUuid, created.id, created.slug, input.outboundTargets, now);
	await tx
		.update(pageLinks)
		.set({ targetPageId: created.id })
		.where(
			and(
				eq(pageLinks.workspaceId, wsUuid),
				eq(pageLinks.targetSlug, created.slug),
				isNull(pageLinks.targetPageId)
			)
		);

	const hydrated = await hydratePageRows(tx, [created], wsUuid, input.workspaceId);
	if (!hydrated[0]) throw new Error('Failed to create page record');
	return hydrated[0];
}

/**
 * Creates the page, normalized tags, initial version, all outbound links
 * (resolved + broken), and resolves inbound links atomically in one transaction.
 */
export async function insertPage(input: CreatePageRecordInput): Promise<PageRow> {
	await getDb();
	const createdRow = await withTx((tx) =>
		insertPageRecordTx(tx as DbTransaction, input)
	);
	if (!createdRow) throw new Error('Failed to create page record');
	return createdRow;
}

/**
 * Transactional page update used by multi-step flows (e.g. approval review).
 * Callers own the transaction and must have already resolved workspace scope.
 */
export async function updatePageRecordTx(
	tx: DbTransaction,
	input: UpdatePageRecordInput
): Promise<PageRow> {
	if (!isValidUuid(input.id)) throw new Error('Failed to update page record');
	const now = toDate(input.now);
	const normalizedTags = normalizeTags(input.tags);
	const wsUuid = await requireWorkspaceIdBySlug(tx, input.workspaceId);
	const [existing] = await tx
		.select()
		.from(pages)
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, input.id)))
		.limit(1);
	if (!existing) throw new Error('Page not found');

	const existingFrontmatter: PageFrontmatter =
		existing.frontmatter && typeof existing.frontmatter === 'object'
			? existing.frontmatter
			: {};
	const mergedFrontmatter: PageFrontmatter = {
		...existingFrontmatter,
		...input.frontmatter,
		tags: normalizedTags
	};

	const [updated] = await tx
		.update(pages)
		.set({
			slug: input.path,
			title: input.title,
			description: input.description,
			icon: input.icon,
			content: input.content,
			status: input.publishState,
			...(input.visibility ? { visibility: input.visibility } : {}),
			frontmatter: mergedFrontmatter,
			updatedAt: now
		})
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, input.id)))
		.returning();
	if (!updated) throw new Error('Failed to update page record');

	await syncPageTagsTx(tx, wsUuid, updated.id, normalizedTags, now);

	const versionNumber =
		input.versionNumber ?? (await nextVersionNumberTx(tx, wsUuid, updated.id));
	await tx.insert(pageVersions).values({
		workspaceId: wsUuid,
		pageId: updated.id,
		versionNumber,
		action: input.action ?? 'updated',
		slug: updated.slug,
		title: updated.title,
		description: updated.description,
		content: updated.content,
		tags: normalizedTags,
		frontmatter: mergedFrontmatter,
		reason: input.reason ?? '',
		createdAt: now
	});

	if (existing.slug !== updated.slug) {
		// Follow inbound references when a page path changes.
		await tx
			.update(pageLinks)
			.set({ targetSlug: updated.slug, targetPageId: updated.id })
			.where(
				and(
					eq(pageLinks.workspaceId, wsUuid),
					or(
						eq(pageLinks.targetPageId, updated.id),
						eq(pageLinks.targetSlug, existing.slug)
					)
				)
			);
		// Reconnect broken links that already pointed at the new slug.
		await tx
			.update(pageLinks)
			.set({ targetPageId: updated.id })
			.where(
				and(
					eq(pageLinks.workspaceId, wsUuid),
					eq(pageLinks.targetSlug, updated.slug),
					isNull(pageLinks.targetPageId)
				)
			);
	}

	await replaceOutboundLinksTx(
		tx,
		wsUuid,
		updated.id,
		updated.slug,
		input.outboundTargets,
		now
	);

	const hydrated = await hydratePageRows(tx, [updated], wsUuid, input.workspaceId);
	if (!hydrated[0]) throw new Error('Failed to update page record');
	return hydrated[0];
}

/**
 * Updates page content/metadata, syncs tags/frontmatter, appends a version,
 * rewrites outbound links, and follows moved paths atomically.
 */
export async function updatePageRecord(input: UpdatePageRecordInput): Promise<PageRow> {
	if (!isValidUuid(input.id)) throw new Error('Failed to update page record');
	await getDb();
	const updatedRow = await withTx((tx) =>
		updatePageRecordTx(tx as DbTransaction, input)
	);
	if (!updatedRow) throw new Error('Failed to update page record');
	return updatedRow;
}

export async function setPagePinnedFlag(
	pageId: string,
	isPinned: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageRow> {
	if (!isValidUuid(pageId)) throw new Error('Page not found');
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const [updated] = await db
		.update(pages)
		.set({ isPinned, updatedAt: new Date() })
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, pageId)))
		.returning();
	if (!updated) throw new Error('Page not found');
	const [row] = await hydratePageRows(db, [updated], wsUuid, workspaceId);
	if (!row) throw new Error('Page not found');
	return row;
}

export async function setPageLockedFlag(
	pageId: string,
	isLocked: boolean,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageRow> {
	if (!isValidUuid(pageId)) throw new Error('Page not found');
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const [updated] = await db
		.update(pages)
		.set({ isLocked, updatedAt: new Date() })
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, pageId)))
		.returning();
	if (!updated) throw new Error('Page not found');
	const [row] = await hydratePageRows(db, [updated], wsUuid, workspaceId);
	if (!row) throw new Error('Page not found');
	return row;
}

export async function replacePageTags(
	pageId: string,
	tagList: string[],
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(pageId)) return;
	await getDb();
	const normalizedTags = normalizeTags(tagList);
	await withTx(async (tx) => {
		const wsUuid = await requireWorkspaceIdBySlug(tx, workspaceId);
		const [existing] = await tx
			.select({ id: pages.id, frontmatter: pages.frontmatter })
			.from(pages)
			.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, pageId)))
			.limit(1);
		if (!existing) return;

		const now = new Date();
		await syncPageTagsTx(tx, wsUuid, existing.id, normalizedTags, now);
		const existingFrontmatter: PageFrontmatter =
			existing.frontmatter && typeof existing.frontmatter === 'object'
				? existing.frontmatter
				: {};
		await tx
			.update(pages)
			.set({
				frontmatter: { ...existingFrontmatter, tags: normalizedTags },
				updatedAt: now
			})
			.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, pageId)));
	});
}

export async function deletePageById(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(pageId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(pages)
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, pageId)));
}

export async function deletePagesByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(pages).where(eq(pages.workspaceId, wsUuid));
}

/**
 * PostgreSQL full-text + trigram score map used by search.service for hybrid
 * scoring. Returns page UUID -> combined score for the requested workspace.
 */
export async function searchPagesFullTextBm25(
	rawQuery: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<Map<string, number>> {
	const cleaned = rawQuery.trim();
	const scoreMap = new Map<string, number>();
	if (cleaned.length < 2) return scoreMap;

	try {
		const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
		if (!wsUuid) return scoreMap;
		const likePattern = `%${cleaned}%`;
		const rows = await db
			.select({
				id: pages.id,
				score: sql<number>`(
					ts_rank(${pages.searchVector}, websearch_to_tsquery('simple', ${cleaned})) * 10.0
					+ similarity(${pages.title}, ${cleaned}) * 4.0
					+ similarity(${pages.slug}, ${cleaned}) * 2.0
				)::float8`
			})
			.from(pages)
			.where(
				and(
					eq(pages.workspaceId, wsUuid),
					sql`(
						${pages.searchVector} @@ websearch_to_tsquery('simple', ${cleaned})
						OR ${pages.title} ILIKE ${likePattern}
						OR ${pages.slug} ILIKE ${likePattern}
						OR ${pages.title} % ${cleaned}
						OR ${pages.slug} % ${cleaned}
					)`
				)
			);

		for (const row of rows) {
			const score = Number(row.score);
			if (Number.isFinite(score) && score > 0) scoreMap.set(row.id, score);
		}
	} catch {
		// Malformed/unsupported FTS query falls back to pure hybrid fuzzy scoring.
	}
	return scoreMap;
}
