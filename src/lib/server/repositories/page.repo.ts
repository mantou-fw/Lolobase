import type { PageSummary, PublishState } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { entityId, toIdString, toIsoString } from '../db/record-id.js';

export interface PageRow extends PageSummary {
	workspaceId: string;
	content: string;
	outboundTargets: string[];
}

interface RawPageRecord {
	id: unknown;
	workspace_id?: string;
	path: string;
	title: string;
	description?: string;
	icon?: string;
	content?: string;
	tags?: string[];
	publish_state?: string;
	is_pinned?: boolean;
	is_locked?: boolean;
	outbound_targets?: string[];
	created_at?: unknown;
	updated_at?: unknown;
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
}

export interface UpdatePageRecordInput {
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
}

function mapRawToPageRow(raw: RawPageRecord): PageRow {
	return {
		id: toIdString(raw.id),
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		path: raw.path,
		title: raw.title,
		description: raw.description ?? '',
		icon: raw.icon ?? '',
		content: raw.content ?? '',
		tags: Array.isArray(raw.tags) ? raw.tags : [],
		publishState: raw.publish_state === 'draft' ? 'draft' : 'published',
		isPinned: Boolean(raw.is_pinned),
		isLocked: Boolean(raw.is_locked),
		outboundTargets: Array.isArray(raw.outbound_targets) ? raw.outbound_targets : [],
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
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
	const db = await getDb();
	const [rows] = await runQuery<[RawPageRecord[]]>(
		db,
		'SELECT * FROM page WHERE workspace_id = $ws AND path = $path LIMIT 1;',
		{ ws: workspaceId, path: pagePath }
	);
	const first = rows?.[0];
	return first ? mapRawToPageRow(first) : null;
}

export async function findPageById(pageId: string): Promise<PageRow | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawPageRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('page', pageId)
	});
	const first = rows?.[0];
	return first ? mapRawToPageRow(first) : null;
}

export async function findAllPages(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageRow[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawPageRecord[]]>(
		db,
		'SELECT * FROM page WHERE workspace_id = $ws ORDER BY is_pinned DESC, updated_at DESC;',
		{ ws: workspaceId }
	);
	return (rows ?? []).map(mapRawToPageRow);
}

// Navigation, tags and briefs don't need Markdown bodies or link targets.
export async function findPageSummaries(workspaceId: string): Promise<PageSummary[]> {
	const [rows] = await runQuery<[RawPageRecord[]]>(
		await getDb(),
		'SELECT * OMIT content, outbound_targets FROM page WHERE workspace_id = $ws ORDER BY is_pinned DESC, updated_at DESC;',
		{ ws: workspaceId }
	);
	return rows.map((row) => toPageSummary(mapRawToPageRow(row)));
}

export async function countPagesByWorkspace(): Promise<Map<string, number>> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ workspace_id?: string }>]>(
		db,
		'SELECT workspace_id FROM page;'
	);
	const counts = new Map<string, number>();
	for (const row of rows ?? []) {
		const ws = row.workspace_id || DEFAULT_WORKSPACE_SLUG;
		counts.set(ws, (counts.get(ws) ?? 0) + 1);
	}
	return counts;
}

export async function findPagesByPaths(
	paths: string[],
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageRow[]> {
	if (paths.length === 0) return [];
	const db = await getDb();
	const [rows] = await runQuery<[RawPageRecord[]]>(
		db,
		'SELECT * FROM page WHERE workspace_id = $ws AND path INSIDE $paths;',
		{ ws: workspaceId, paths }
	);
	return (rows ?? []).map(mapRawToPageRow);
}

export async function insertPage(input: CreatePageRecordInput): Promise<PageRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawPageRecord[]]>(
		db,
		`CREATE page SET
			workspace_id = $workspaceId,
			path = $path,
			title = $title,
			description = $description,
			icon = $icon,
			content = $content,
			tags = $tags,
			publish_state = $publishState,
			is_pinned = false,
			is_locked = false,
			outbound_targets = $outboundTargets,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create page record');
	return mapRawToPageRow(created);
}

export async function updatePageRecord(input: UpdatePageRecordInput): Promise<PageRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawPageRecord[]]>(
		db,
		`UPDATE $id SET
			path = $path,
			title = $title,
			description = $description,
			icon = $icon,
			content = $content,
			tags = $tags,
			publish_state = $publishState,
			outbound_targets = $outboundTargets,
			updated_at = $now
		RETURN AFTER;`,
		{
			id: entityId('page', input.id),
			path: input.path,
			title: input.title,
			description: input.description,
			icon: input.icon,
			content: input.content,
			tags: input.tags,
			publishState: input.publishState,
			outboundTargets: input.outboundTargets,
			now: input.now
		}
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Failed to update page record');
	return mapRawToPageRow(updated);
}

export async function setPagePinnedFlag(pageId: string, isPinned: boolean): Promise<PageRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawPageRecord[]]>(
		db,
		'UPDATE $id SET is_pinned = $isPinned, updated_at = $now RETURN AFTER;',
		{ id: entityId('page', pageId), isPinned, now: new Date().toISOString() }
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Page not found');
	return mapRawToPageRow(updated);
}

export async function setPageLockedFlag(pageId: string, isLocked: boolean): Promise<PageRow> {
	const db = await getDb();
	const [rows] = await runQuery<[RawPageRecord[]]>(
		db,
		'UPDATE $id SET is_locked = $isLocked, updated_at = $now RETURN AFTER;',
		{ id: entityId('page', pageId), isLocked, now: new Date().toISOString() }
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Page not found');
	return mapRawToPageRow(updated);
}

export async function replacePageTags(pageId: string, tags: string[]): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'UPDATE $id SET tags = $tags, updated_at = $now;', {
		id: entityId('page', pageId),
		tags,
		now: new Date().toISOString()
	});
}

export async function deletePageById(pageId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: entityId('page', pageId) });
}

export async function deletePagesByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE page WHERE workspace_id = $ws;', { ws: workspaceId });
}

interface RawBm25Hit {
	id: unknown;
	title_score?: number;
	path_score?: number;
	desc_score?: number;
	content_score?: number;
}

export async function searchPagesFullTextBm25(
	rawQuery: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<Map<string, number>> {
	const cleaned = rawQuery.trim();
	const scoreMap = new Map<string, number>();
	if (cleaned.length < 2) return scoreMap;

	try {
		const db = await getDb();
		const [rows] = await runQuery<[RawBm25Hit[]]>(
			db,
			`SELECT
				id,
				search::score(0) AS title_score,
				search::score(1) AS path_score,
				search::score(2) AS desc_score,
				search::score(3) AS content_score
			FROM page
			WHERE workspace_id = $ws
				AND (title @0@ $q OR path @1@ $q OR description @2@ $q OR content @3@ $q);`,
			{ ws: workspaceId, q: cleaned }
		);

		for (const row of rows ?? []) {
			const id = toIdString(row.id);
			const weighted =
				(Number(row.title_score) || 0) * 3.0 +
				(Number(row.path_score) || 0) * 2.5 +
				(Number(row.desc_score) || 0) * 1.5 +
				(Number(row.content_score) || 0) * 1.0;
			if (weighted > 0) {
				scoreMap.set(id, weighted);
			}
		}
	} catch {
		// Fall back cleanly to hybrid fuzzy scorer if an unusual query cannot be parsed by FTS
	}

	return scoreMap;
}
