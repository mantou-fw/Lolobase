import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isValidUuid } from '../db/record-id.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	countAssetsByWorkspace,
	deleteAssetById,
	deleteAssetsByWorkspace,
	findAssetById,
	insertAsset,
	listAssets,
	toPublicAsset
} from './asset.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('asset.repo (PostgreSQL)', () => {
	const ws = 'p1-assets';
	const other = 'p1-assets-other';
	const now = new Date().toISOString();

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: ws, name: 'P1 Assets', description: '', icon: '🖼️', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
		await insertWorkspace({
			slug: other, name: 'P1 Assets Other', description: '', icon: '🖼️', homePath: 'home',
			showDraftsInSidebar: true, isDefault: false, now
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('supports CRUD, workspace-scoped listing, and public mapping', async () => {
		expect(await listAssets(ws)).toEqual([]);

		const asset = await insertAsset({
			workspaceId: ws,
			fileName: 'diagram.png',
			storedName: 'stored-diagram.png',
			mimeType: 'image/png',
			kind: 'image',
			sizeBytes: 2048,
			createdAt: now
		});
		expect(isValidUuid(asset.id)).toBe(true);
		expect(asset.workspaceId).toBe(ws);
		expect(asset.storedName).toBe('stored-diagram.png');
		expect(asset.url).toBe(`/_api/assets/${asset.id}`);
		expect(toPublicAsset(asset)).toEqual({
			id: asset.id,
			fileName: 'diagram.png',
			mimeType: 'image/png',
			kind: 'image',
			sizeBytes: 2048,
			url: `/_api/assets/${asset.id}`,
			createdAt: now
		});

		const doc = await insertAsset({
			workspaceId: ws,
			fileName: 'notes.pdf',
			storedName: 'stored-notes.pdf',
			mimeType: 'application/pdf',
			kind: 'document',
			sizeBytes: 4096,
			createdAt: new Date(Date.now() + 1000).toISOString()
		});

		const listed = await listAssets(ws);
		expect(listed.map((item) => item.id)).toEqual([doc.id, asset.id]);
		expect((await findAssetById(asset.id, ws))?.fileName).toBe('diagram.png');
		expect(await findAssetById(asset.id, other)).toBeNull();
		expect(await findAssetById('not-a-uuid', ws)).toBeNull();
		expect(await listAssets(other)).toEqual([]);

		const counts = await countAssetsByWorkspace();
		expect(counts.get(ws)).toBe(2);
		expect(counts.get('default') ?? 0).toBe(0);

		await expect(
			insertAsset({
				workspaceId: ws,
				fileName: 'duplicate.png',
				storedName: 'stored-diagram.png',
				mimeType: 'image/png',
				kind: 'image',
				sizeBytes: 1,
				createdAt: now
			})
		).rejects.toThrow();
		await expect(
			insertAsset({
				workspaceId: 'missing-workspace',
				fileName: 'x',
				storedName: 'x',
				mimeType: 'image/png',
				kind: 'image',
				sizeBytes: 1,
				createdAt: now
			})
		).rejects.toThrow(/Workspace "missing-workspace" not found/);

		await deleteAssetById(asset.id, other);
		expect(await findAssetById(asset.id, ws)).not.toBeNull();
		await deleteAssetById(asset.id, ws);
		expect(await findAssetById(asset.id, ws)).toBeNull();
		await deleteAssetsByWorkspace(ws);
		expect(await listAssets(ws)).toEqual([]);
	});
});
