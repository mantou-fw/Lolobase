import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isValidUuid } from '../db/record-id.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	deleteFolderById,
	deleteFoldersByWorkspace,
	findFolderByPath,
	insertFolder,
	listFolders,
	updateFolderRecord
} from './folder.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('folder.repo (PostgreSQL)', () => {
	const now = new Date().toISOString();

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: 'p0b-folders',
			name: 'P0B Folders',
			description: '',
			icon: '📁',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('supports CRUD scoped to a workspace', async () => {
		expect(await listFolders('p0b-folders')).toEqual([]);
		expect(await findFolderByPath('guides', 'p0b-folders')).toBeNull();

		const guides = await insertFolder({
			workspaceId: 'p0b-folders',
			path: 'guides',
			label: 'Guides',
			icon: '📘',
			now
		});
		expect(isValidUuid(guides.id)).toBe(true);
		expect(guides.workspaceId).toBe('p0b-folders');
		expect(guides.path).toBe('guides');
		expect(guides.label).toBe('Guides');

		const runbooks = await insertFolder({
			workspaceId: 'p0b-folders',
			path: 'runbooks',
			label: 'Runbooks',
			icon: '🧰',
			now
		});

		expect((await listFolders('p0b-folders')).map((folder) => folder.path)).toEqual([
			'guides',
			'runbooks'
		]);
		expect((await findFolderByPath('guides', 'p0b-folders'))?.id).toBe(guides.id);

		const updated = await updateFolderRecord(
			{
				id: guides.id,
				path: 'guides/onboarding',
				label: 'Onboarding',
				now: new Date().toISOString()
			},
			'p0b-folders'
		);
		expect(updated.path).toBe('guides/onboarding');
		expect(updated.label).toBe('Onboarding');
		expect(await findFolderByPath('guides', 'p0b-folders')).toBeNull();

		await deleteFolderById(runbooks.id, 'p0b-folders');
		expect(await findFolderByPath('runbooks', 'p0b-folders')).toBeNull();

		await deleteFoldersByWorkspace('p0b-folders');
		expect(await listFolders('p0b-folders')).toEqual([]);
	});

	it('rejects cross-workspace updates/deletes and duplicate paths', async () => {
		const defaultFolder = await insertFolder({
			workspaceId: 'default',
			path: 'shared-folder',
			label: 'Shared',
			icon: '📂',
			now
		});
		const target = await insertFolder({
			workspaceId: 'p0b-folders',
			path: 'isolated',
			label: 'Isolated',
			icon: '🔒',
			now
		});

		await expect(
			updateFolderRecord(
				{
					id: target.id,
					path: 'hijacked',
					label: 'Hijacked',
					now
				},
				'default'
			)
		).rejects.toThrow(/Folder not found/);
		await deleteFolderById(target.id, 'default');
		expect((await findFolderByPath('isolated', 'p0b-folders'))?.id).toBe(target.id);

		// Workspace listing/isolation: default folder is invisible from the other workspace.
		expect(await findFolderByPath('shared-folder', 'p0b-folders')).toBeNull();
		expect((await findFolderByPath('shared-folder', 'default'))?.id).toBe(defaultFolder.id);

		await expect(
			insertFolder({
				workspaceId: 'p0b-folders',
				path: 'isolated',
				label: 'Duplicate',
				icon: '❌',
				now
			})
		).rejects.toThrow();

		await expect(
			insertFolder({
				workspaceId: 'missing-workspace',
				path: 'nope',
				label: 'Nope',
				icon: '',
				now
			})
		).rejects.toThrow(/Workspace "missing-workspace" not found/);
	});
});
