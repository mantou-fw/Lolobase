import { and, desc, eq, sql } from 'drizzle-orm';
import type { PageVersion, VersionAction } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { isValidUuid } from '../db/record-id.js';
import { pageVersions, pages, type PageVersionRow } from '../db/schema.js';
import {
	findWorkspaceScope,
	openWorkspaceScope
} from './workspace-scope.js';

export interface InsertVersionInput {
	workspaceId: string;
	pageId: string;
	versionNumber: number;
	action: VersionAction;
	path: string;
	title: string;
	description: string;
	content: string;
	tags: string[];
	reason: string;
	createdAt: string;
}

function toDate(value: string | Date): Date {
	const parsed = value instanceof Date ? value : new Date(value);
	return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function toVersionAction(raw: string): VersionAction {
	if (raw === 'created' || raw === 'moved' || raw === 'restored') return raw;
	return 'updated';
}

function mapRowToVersion(row: PageVersionRow): PageVersion {
	return {
		id: row.id,
		pageId: row.pageId,
		versionNumber: Number(row.versionNumber ?? 1),
		action: toVersionAction(row.action),
		path: row.slug,
		title: row.title,
		description: row.description ?? '',
		content: row.content ?? '',
		tags: Array.isArray(row.tags) ? row.tags : [],
		reason: row.reason ?? '',
		createdAt: row.createdAt.toISOString()
	};
}

export async function listVersionsByPageId(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageVersion[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid || !isValidUuid(pageId)) return [];
	const rows = await db
		.select()
		.from(pageVersions)
		.where(and(eq(pageVersions.workspaceId, wsUuid), eq(pageVersions.pageId, pageId)))
		.orderBy(desc(pageVersions.versionNumber));
	return rows.map(mapRowToVersion);
}

export async function findVersionById(
	versionId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageVersion | null> {
	if (!isValidUuid(versionId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(pageVersions)
		.where(and(eq(pageVersions.workspaceId, wsUuid), eq(pageVersions.id, versionId)))
		.limit(1);
	return row ? mapRowToVersion(row) : null;
}

async function getNextVersionNumberForWorkspace(
	workspaceId: string,
	pageId: string
): Promise<number> {
	if (!isValidUuid(pageId)) return 1;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return 1;
	const [row] = await db
		.select({ maxVersion: sql<number>`coalesce(max(${pageVersions.versionNumber}), 0)::int` })
		.from(pageVersions)
		.where(and(eq(pageVersions.workspaceId, wsUuid), eq(pageVersions.pageId, pageId)));
	return Number(row?.maxVersion ?? 0) + 1;
}

export async function getNextVersionNumber(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<number> {
	return getNextVersionNumberForWorkspace(workspaceId, pageId);
}

export async function countAllVersions(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<number> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return 0;
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(pageVersions)
		.where(eq(pageVersions.workspaceId, wsUuid));
	return Number(row?.count ?? 0);
}

export async function listAllVersions(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageVersion[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(pageVersions)
		.where(eq(pageVersions.workspaceId, wsUuid))
		.orderBy(desc(pageVersions.createdAt));
	return rows.map(mapRowToVersion);
}

export async function insertPageVersion(input: InsertVersionInput): Promise<PageVersion> {
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	if (!isValidUuid(input.pageId)) {
		throw new Error('Invalid page id for version record');
	}
	const [page] = await db
		.select({ id: pages.id })
		.from(pages)
		.where(and(eq(pages.workspaceId, wsUuid), eq(pages.id, input.pageId)))
		.limit(1);
	if (!page) {
		throw new Error('Page not found in workspace');
	}
	const [created] = await db
		.insert(pageVersions)
		.values({
			workspaceId: wsUuid,
			pageId: input.pageId,
			versionNumber: input.versionNumber,
			action: input.action,
			slug: input.path,
			title: input.title,
			description: input.description,
			content: input.content,
			tags: input.tags,
			reason: input.reason,
			createdAt: toDate(input.createdAt)
		})
		.returning();
	if (!created) throw new Error('Failed to create version record');
	return mapRowToVersion(created);
}

export async function deleteVersionsByPageId(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(pageId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(pageVersions)
		.where(and(eq(pageVersions.workspaceId, wsUuid), eq(pageVersions.pageId, pageId)));
}

export async function deleteVersionsByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(pageVersions).where(eq(pageVersions.workspaceId, wsUuid));
}
