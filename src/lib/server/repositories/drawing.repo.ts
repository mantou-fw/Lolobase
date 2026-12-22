import { and, desc, eq } from 'drizzle-orm';
import { parseExcalidrawScene } from '../../domain/drawing/drawing.schema.js';
import type { DrawingDetail, DrawingSummary } from '../../domain/drawing/drawing.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { isValidUuid } from '../db/record-id.js';
import { drawings, type DrawingRow as DrawingTableRow } from '../db/schema.js';
import { findWorkspaceScope, openWorkspaceScope } from './workspace-scope.js';

function mapRowToSummary(row: DrawingTableRow, workspaceSlug: string): DrawingSummary {
	return {
		id: row.id,
		workspaceId: workspaceSlug,
		title: row.title,
		description: row.description ?? '',
		elementCount: Number(row.elementCount ?? 0),
		createdBy: row.createdByName || 'Local Author',
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	};
}

function mapRowToDetail(row: DrawingTableRow, workspaceSlug: string): DrawingDetail {
	const scene = parseExcalidrawScene(JSON.stringify(row.canvasData ?? {}));
	return {
		...mapRowToSummary(row, workspaceSlug),
		sceneJson: JSON.stringify(scene),
		scene
	};
}

export async function listDrawings(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<DrawingSummary[]> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return [];
	const rows = await db
		.select()
		.from(drawings)
		.where(eq(drawings.workspaceId, wsUuid))
		.orderBy(desc(drawings.updatedAt));
	return rows.map((row) => mapRowToSummary(row, workspaceId));
}

export async function findDrawingById(
	drawingId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<DrawingDetail | null> {
	if (!isValidUuid(drawingId)) return null;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return null;
	const [row] = await db
		.select()
		.from(drawings)
		.where(and(eq(drawings.workspaceId, wsUuid), eq(drawings.id, drawingId)))
		.limit(1);
	return row ? mapRowToDetail(row, workspaceId) : null;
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
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(input.workspaceId);
	const scene = parseExcalidrawScene(input.sceneJson);
	const now = new Date(input.now);
	const [created] = await db
		.insert(drawings)
		.values({
			workspaceId: wsUuid,
			title: input.title,
			description: input.description,
			canvasData: scene as unknown as Record<string, unknown>,
			elementCount: scene.elements.length,
			createdBy: null,
			createdByName: input.createdBy || 'Local Author',
			createdAt: now,
			updatedAt: now
		})
		.returning();
	if (!created) throw new Error('Failed to create drawing');
	return mapRowToDetail(created, input.workspaceId);
}

export async function updateDrawingRecord(
	input: {
		id: string;
		title: string;
		description: string;
		sceneJson: string;
		elementCount: number;
		now: string;
	},
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<DrawingDetail> {
	if (!isValidUuid(input.id)) throw new Error('Drawing not found');
	const { db, workspaceId: wsUuid } = await openWorkspaceScope(workspaceId);
	const scene = parseExcalidrawScene(input.sceneJson);
	const [updated] = await db
		.update(drawings)
		.set({
			title: input.title,
			description: input.description,
			canvasData: scene as unknown as Record<string, unknown>,
			elementCount: scene.elements.length,
			updatedAt: new Date(input.now)
		})
		.where(and(eq(drawings.workspaceId, wsUuid), eq(drawings.id, input.id)))
		.returning();
	if (!updated) throw new Error('Drawing not found');
	return mapRowToDetail(updated, workspaceId);
}

export async function deleteDrawingById(
	drawingId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(drawingId)) return;
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db
		.delete(drawings)
		.where(and(eq(drawings.workspaceId, wsUuid), eq(drawings.id, drawingId)));
}

export async function deleteDrawingsByWorkspace(workspaceId: string): Promise<void> {
	const { db, workspaceId: wsUuid } = await findWorkspaceScope(workspaceId);
	if (!wsUuid) return;
	await db.delete(drawings).where(eq(drawings.workspaceId, wsUuid));
}
