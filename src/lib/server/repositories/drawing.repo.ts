import { parseExcalidrawScene } from '../../domain/drawing/drawing.schema.js';
import type { DrawingDetail, DrawingSummary } from '../../domain/drawing/drawing.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { runQuery } from '../db/client.js';
import { entityId, toIdString, toIsoString } from '../db/record-id.js';

interface RawDrawingRecord {
	id: unknown;
	workspace_id?: string;
	title: string;
	description?: string;
	scene_json?: string;
	element_count?: number;
	created_by?: string;
	created_at?: unknown;
	updated_at?: unknown;
}

function mapRawToSummary(raw: RawDrawingRecord): DrawingSummary {
	return {
		id: toIdString(raw.id),
		workspaceId: raw.workspace_id || DEFAULT_WORKSPACE_SLUG,
		title: raw.title,
		description: raw.description ?? '',
		elementCount: Number(raw.element_count ?? 0),
		createdBy: raw.created_by || 'Local Author',
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
}

function mapRawToDetail(raw: RawDrawingRecord): DrawingDetail {
	const sceneJson = raw.scene_json ?? '';
	const scene = parseExcalidrawScene(sceneJson);
	return {
		...mapRawToSummary(raw),
		sceneJson: JSON.stringify(scene),
		scene
	};
}

export async function listDrawings(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<DrawingSummary[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawDrawingRecord[]]>(
		db,
		'SELECT id, workspace_id, title, description, element_count, created_by, created_at, updated_at FROM drawing WHERE workspace_id = $ws ORDER BY updated_at DESC;',
		{ ws: workspaceId }
	);
	return (rows ?? []).map(mapRawToSummary);
}

export async function findDrawingById(drawingId: string): Promise<DrawingDetail | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawDrawingRecord[]]>(db, 'SELECT * FROM $id LIMIT 1;', {
		id: entityId('drawing', drawingId)
	});
	const first = rows?.[0];
	return first ? mapRawToDetail(first) : null;
}

export async function insertDrawing(input: {
	workspaceId: string;
	title: string;
	description: string;
	sceneJson: string;
	elementCount: number;
	createdBy: string;
	now: string;
}): Promise<DrawingDetail> {
	const db = await getDb();
	const [rows] = await runQuery<[RawDrawingRecord[]]>(
		db,
		`CREATE drawing SET
			workspace_id = $workspaceId,
			title = $title,
			description = $description,
			scene_json = $sceneJson,
			element_count = $elementCount,
			created_by = $createdBy,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create drawing');
	return mapRawToDetail(created);
}

export async function updateDrawingRecord(input: {
	id: string;
	title: string;
	description: string;
	sceneJson: string;
	elementCount: number;
	now: string;
}): Promise<DrawingDetail> {
	const db = await getDb();
	const [rows] = await runQuery<[RawDrawingRecord[]]>(
		db,
		`UPDATE $id SET
			title = $title,
			description = $description,
			scene_json = $sceneJson,
			element_count = $elementCount,
			updated_at = $now
		RETURN AFTER;`,
		{
			id: entityId('drawing', input.id),
			title: input.title,
			description: input.description,
			sceneJson: input.sceneJson,
			elementCount: input.elementCount,
			now: input.now
		}
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Drawing not found');
	return mapRawToDetail(updated);
}

export async function deleteDrawingById(drawingId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: entityId('drawing', drawingId) });
}

export async function deleteDrawingsByWorkspace(workspaceId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE drawing WHERE workspace_id = $ws;', { ws: workspaceId });
}
