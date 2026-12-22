import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEmptyExcalidrawScene } from '../../domain/drawing/drawing.schema.js';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	deleteDrawingById,
	deleteDrawingsByWorkspace,
	findDrawingById,
	insertDrawing,
	listDrawings,
	updateDrawingRecord
} from './drawing.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('drawing.repo (PostgreSQL)', () => {
	const ws = 'p1-drawings';
	const other = 'p1-drawings-other';
	const scene = createEmptyExcalidrawScene();
	scene.elements.push({
		id: 'r1',
		type: 'rectangle',
		x: 10,
		y: 20,
		width: 120,
		height: 60,
		strokeColor: '#3b82f6',
		backgroundColor: 'transparent',
		strokeWidth: 2,
		opacity: 100
	});

	beforeAll(async () => {
		await resetTestDatabase();
		const now = new Date().toISOString();
		await insertWorkspace({
			slug: ws, name: 'P1 Drawings', description: '', icon: '🎨', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		await insertWorkspace({
			slug: other, name: 'P1 Drawings Other', description: '', icon: '🎨', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('stores Excalidraw scene in canvas_data JSONB and supports update/delete scoped by workspace', async () => {
		const created = await insertDrawing({
			workspaceId: ws,
			title: 'System Sketch',
			description: 'Initial canvas',
			sceneJson: JSON.stringify(scene),
			elementCount: scene.elements.length,
			createdBy: 'Tester',
			now: new Date().toISOString()
		});
		expect(created.workspaceId).toBe(ws);
		expect(created.title).toBe('System Sketch');
		expect(created.createdBy).toBe('Tester');
		expect(created.elementCount).toBe(1);
		expect(created.scene.elements).toHaveLength(1);
		expect(created.scene.elements[0].id).toBe('r1');

		const raw = await getPool().query<{
			canvas_data: { type?: string; elements?: unknown[] };
			element_count: number;
		}>(
			`SELECT canvas_data, element_count FROM drawings WHERE id = $1`,
			[created.id]
		);
		expect(raw.rows[0]?.canvas_data.type).toBe('excalidraw');
		expect(raw.rows[0]?.canvas_data.elements).toHaveLength(1);
		expect(raw.rows[0]?.element_count).toBe(1);

		expect((await findDrawingById(created.id, ws))?.sceneJson).toContain('"id":"r1"');
		expect(await findDrawingById(created.id, other)).toBeNull();
		expect(await findDrawingById('not-a-uuid', ws)).toBeNull();
		expect((await listDrawings(ws)).map((item) => item.id)).toContain(created.id);
		expect(await listDrawings(other)).toEqual([]);

		const nextScene = {
			...scene,
			elements: [
				...scene.elements,
				{
					id: 'e2',
					type: 'ellipse' as const,
					x: 100,
					y: 100,
					width: 80,
					height: 80,
					strokeColor: '#10b981',
					backgroundColor: 'transparent',
					strokeWidth: 2,
					opacity: 100
				}
			]
		};
		const updated = await updateDrawingRecord(
			{
				id: created.id,
				title: 'System Sketch v2',
				description: 'Updated',
				sceneJson: JSON.stringify(nextScene),
				elementCount: nextScene.elements.length,
				now: new Date(Date.now() + 1000).toISOString()
			},
			ws
		);
		expect(updated.title).toBe('System Sketch v2');
		expect(updated.elementCount).toBe(2);
		expect(updated.scene.elements).toHaveLength(2);

		await expect(
			updateDrawingRecord(
				{
					id: created.id,
					title: 'Hijacked',
					description: '',
					sceneJson: JSON.stringify(nextScene),
					elementCount: 2,
					now: new Date().toISOString()
				},
				other
			)
		).rejects.toThrow(/Drawing not found/);

		await deleteDrawingById(created.id, other);
		expect(await findDrawingById(created.id, ws)).not.toBeNull();
		await deleteDrawingById(created.id, ws);
		expect(await findDrawingById(created.id, ws)).toBeNull();

		await insertDrawing({
			workspaceId: ws,
			title: 'Another',
			description: '',
			sceneJson: '',
			elementCount: 0,
			createdBy: 'Tester',
			now: new Date().toISOString()
		});
		await deleteDrawingsByWorkspace(ws);
		expect(await listDrawings(ws)).toEqual([]);
	});
});
