import type { PageVersion, VersionAction } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { entityId, toIdString, toIsoString } from '../db/record-id.js';

interface RawVersionRecord {
	id: unknown;
	workspace_id?: string;
	page_id: string;
	version_number: number;
	action: string;
	path: string;
	title: string;
	description?: string;
	content?: string;
	tags?: string[];
	reason?: string;
	created_at?: unknown;
}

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

function toVersionAction(raw: string): VersionAction {
	if (raw === 'created' || raw === 'moved' || raw === 'restored') return raw;
	return 'updated';
}

function mapRawToVersion(raw: RawVersionRecord): PageVersion {
	return {
		id: toIdString(raw.id),
		pageId: raw.page_id,
		versionNumber: Number(raw.version_number ?? 1),
		action: toVersionAction(raw.action),
		path: raw.path,
		title: raw.title,
		description: raw.description ?? '',
		content: raw.content ?? '',
		tags: Array.isArray(raw.tags) ? raw.tags : [],
		reason: raw.reason ?? '',
		createdAt: toIsoString(raw.created_at)
	};
}

export async function countPageVersions(pageId: string): Promise<number> {
	const [rows] = await runQuery<[Array<{ total: number }>]>(
		await getDb(),
		'SELECT count() AS total FROM page_version WHERE page_id = $pageId GROUP ALL;',
		{ pageId }
	);
	return Number(rows[0]?.total ?? 0);
}

export async function listVersionsByPageId(pageId: string): Promise<PageVersion[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawVersionRecord[]]>(
		db,
		'SELECT * FROM page_version WHERE page_id = $pageId ORDER BY version_number DESC;',
		{ pageId }
	);
	return (rows ?? []).map(mapRawToVersion);
}

export async function findVersionById(versionId: string): Promise<PageVersion | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawVersionRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('page_version', versionId)
	});
	const first = rows?.[0];
	return first ? mapRawToVersion(first) : null;
}

export async function getNextVersionNumber(pageId: string): Promise<number> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ version_number: number }>]>(
		db,
		'SELECT version_number FROM page_version WHERE page_id = $pageId ORDER BY version_number DESC LIMIT 1;',
		{ pageId }
	);
	const latest = rows?.[0]?.version_number ?? 0;
	return Number(latest) + 1;
}

export async function countAllVersions(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<number> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ id: unknown }>]>(
		db,
		'SELECT id FROM page_version WHERE workspace_id = $ws;',
		{ ws: workspaceId }
	);
	return rows?.length ?? 0;
}

export async function listAllVersions(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<PageVersion[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawVersionRecord[]]>(
		db,
		'SELECT * FROM page_version WHERE workspace_id = $ws ORDER BY created_at DESC;',
		{ ws: workspaceId }
	);
	return (rows ?? []).map(mapRawToVersion);
}

export async function insertPageVersion(input: InsertVersionInput): Promise<PageVersion> {
	const db = await getDb();
	const [rows] = await runQuery<[RawVersionRecord[]]>(
		db,
		`CREATE page_version SET
			workspace_id = $workspaceId,
			page_id = $pageId,
			version_number = $versionNumber,
			action = $action,
			path = $path,
			title = $title,
			description = $description,
			content = $content,
			tags = $tags,
			reason = $reason,
			created_at = $createdAt
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create version record');
	return mapRawToVersion(created);
}

export async function deleteVersionsByPageId(pageId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE page_version WHERE page_id = $pageId;', { pageId });
}

export async function deleteVersionsByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE page_version WHERE workspace_id = $ws;', { ws: workspaceId });
}
