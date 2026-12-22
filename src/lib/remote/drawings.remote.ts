import { command, query } from '$app/server';
import { z } from 'zod';
import {
	createDrawingSchema,
	deleteDrawingSchema,
	updateDrawingSchema
} from '#lib/domain/drawing/drawing.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	createDrawing,
	deleteDrawing,
	getDrawingDetail,
	listWorkspaceDrawings,
	updateDrawing
} from '#lib/server/services/drawing.service.js';

export const fetchDrawings = query(async () => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listWorkspaceDrawings(workspace);
});

export const fetchDrawingById = query(z.string().min(1), async (drawingId) => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return getDrawingDetail(drawingId, workspace);
});

export const createDrawingCommand = command(createDrawingSchema, async (input) => {
	const actor = await assertPermission('drawings:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const created = await createDrawing(input, actor.name, workspace);
	await fetchDrawings().refresh();
	return created;
});

export const updateDrawingCommand = command(updateDrawingSchema, async (input) => {
	await assertPermission('drawings:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const updated = await updateDrawing(input, workspace);
	await Promise.all([fetchDrawings().refresh(), fetchDrawingById(updated.id).refresh()]);
	return updated;
});

export const deleteDrawingCommand = command(deleteDrawingSchema, async ({ id }) => {
	await assertPermission('drawings:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await deleteDrawing(id, workspace);
	await fetchDrawings().refresh();
	return result;
});
