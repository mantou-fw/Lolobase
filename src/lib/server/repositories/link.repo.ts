import type { PageLinkRef } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/surreal/bootstrap.js';
import { runQuery } from '../db/surreal/client.js';
import { toIdString, toRecordId } from '../db/surreal/record-id.js';

interface RawLinkTarget {
	id: unknown;
	path?: string;
	title?: string;
	description?: string;
}

interface RawGraphEdge {
	sourcePath?: string;
	targetPath?: string;
}

function mapRawLinkRef(raw: RawLinkTarget): PageLinkRef | null {
	if (!raw?.path) return null;
	return {
		id: toIdString(raw.id),
		path: raw.path,
		title: raw.title ?? raw.path,
		description: raw.description ?? ''
	};
}

export async function deleteLinksForPage(pageId: string): Promise<void> {
	const db = await getDb();
	const recordId = toRecordId(pageId);
	await runQuery(db, 'DELETE links_to WHERE in = $id OR out = $id;', { id: recordId });
}

export async function deleteLinksByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE links_to WHERE in.workspace_id = $ws OR out.workspace_id = $ws;', {
		ws: workspaceId
	});
}

export async function replaceOutboundLinks(
	sourcePageId: string,
	targetPageIds: string[]
): Promise<void> {
	const db = await getDb();
	const sourceId = toRecordId(sourcePageId);
	await runQuery(db, 'DELETE links_to WHERE in = $from;', { from: sourceId });

	for (const targetId of targetPageIds) {
		if (targetId === sourcePageId) continue;
		await runQuery(db, 'RELATE $from->links_to->$to;', {
			from: sourceId,
			to: toRecordId(targetId)
		});
	}
}

export async function createSingleLink(sourcePageId: string, targetPageId: string): Promise<void> {
	if (sourcePageId === targetPageId) return;
	const db = await getDb();
	const [existing] = await runQuery<[Array<{ id: unknown }>]>(
		db,
		'SELECT id FROM links_to WHERE in = $from AND out = $to LIMIT 1;',
		{ from: toRecordId(sourcePageId), to: toRecordId(targetPageId) }
	);
	if (existing && existing.length > 0) return;

	await runQuery(db, 'RELATE $from->links_to->$to;', {
		from: toRecordId(sourcePageId),
		to: toRecordId(targetPageId)
	});
}

export async function findOutboundLinks(pageId: string): Promise<PageLinkRef[]> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ targets?: RawLinkTarget[] }>]>(
		db,
		'SELECT ->links_to->page.{id, path, title, description} AS targets FROM $id;',
		{ id: toRecordId(pageId) }
	);
	const targets = rows?.[0]?.targets ?? [];
	return targets.map(mapRawLinkRef).filter((item): item is PageLinkRef => item !== null);
}

export async function findBacklinks(pageId: string): Promise<PageLinkRef[]> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ sources?: RawLinkTarget[] }>]>(
		db,
		'SELECT <-links_to<-page.{id, path, title, description} AS sources FROM $id;',
		{ id: toRecordId(pageId) }
	);
	const sources = rows?.[0]?.sources ?? [];
	return sources.map(mapRawLinkRef).filter((item): item is PageLinkRef => item !== null);
}

export async function listAllGraphEdges(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<Array<{ sourcePath: string; targetPath: string }>> {
	const db = await getDb();
	const [rows] = await runQuery<[RawGraphEdge[]]>(
		db,
		'SELECT in.path AS sourcePath, out.path AS targetPath FROM links_to WHERE in.workspace_id = $ws AND out.workspace_id = $ws;',
		{ ws: workspaceId }
	);
	return (rows ?? []).filter((row): row is { sourcePath: string; targetPath: string } =>
		Boolean(row.sourcePath && row.targetPath)
	);
}
