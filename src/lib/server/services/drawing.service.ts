import {
	createEmptyExcalidrawScene,
	parseExcalidrawScene,
	type CreateDrawingInput,
	type UpdateDrawingInput
} from '../../domain/drawing/drawing.schema.js';
import type { DrawingDetail, DrawingSummary } from '../../domain/drawing/drawing.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	deleteDrawingById,
	findDrawingById,
	insertDrawing,
	listDrawings,
	updateDrawingRecord
} from '../repositories/drawing.repo.js';

export async function listWorkspaceDrawings(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<DrawingSummary[]> {
	return listDrawings(workspaceId);
}

export async function getDrawingDetail(
	drawingId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<DrawingDetail | null> {
	const drawing = await findDrawingById(drawingId);
	return drawing?.workspaceId === workspaceId ? drawing : null;
}

export async function createDrawing(
	input: CreateDrawingInput,
	authorName: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<DrawingDetail> {
	const scene = input.sceneJson
		? parseExcalidrawScene(input.sceneJson)
		: createEmptyExcalidrawScene();

	return insertDrawing({
		workspaceId,
		title: input.title,
		description: input.description,
		sceneJson: JSON.stringify(scene),
		elementCount: scene.elements.length,
		createdBy: authorName,
		now: new Date().toISOString()
	});
}

export async function updateDrawing(
	input: UpdateDrawingInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<DrawingDetail> {
	const existing = await findDrawingById(input.id);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Drawing not found in active workspace');
	}

	const scene = parseExcalidrawScene(input.sceneJson);
	return updateDrawingRecord({
		id: existing.id,
		title: input.title,
		description: input.description,
		sceneJson: JSON.stringify(scene),
		elementCount: scene.elements.length,
		now: new Date().toISOString()
	});
}

export async function deleteDrawing(
	drawingId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ deletedId: string }> {
	const existing = await findDrawingById(drawingId);
	if (!existing || existing.workspaceId !== workspaceId) {
		throw new Error('Drawing not found in active workspace');
	}
	await deleteDrawingById(existing.id);
	return { deletedId: existing.id };
}
