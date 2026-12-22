import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isValidUuid } from '../db/record-id.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	deleteWorkspaceById,
	findWorkspaceBySlug,
	insertWorkspace,
	listAllWorkspaces,
	updateWorkspaceDocsManifest,
	updateWorkspaceRecord
} from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('workspace.repo (PostgreSQL)', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('lists the seeded default workspace with canonical PG fields', async () => {
		const workspaces = await listAllWorkspaces();
		expect(workspaces.length).toBe(1);
		const defaultWs = workspaces[0];
		expect(defaultWs.slug).toBe('default');
		expect(defaultWs.name).toBe('Wiki KB');
		expect(defaultWs.isDefault).toBe(true);
		expect(defaultWs.showDraftsInSidebar).toBe(true);
		expect(defaultWs.requireApprovalForEdits).toBe(false);
		expect(isValidUuid(defaultWs.id)).toBe(true);
		expect(defaultWs.createdAt).toBe(new Date(defaultWs.createdAt).toISOString());
	});

	it('inserts, finds, updates, and deletes a workspace by UUID', async () => {
		const now = new Date().toISOString();
		const created = await insertWorkspace({
			slug: 'engineering',
			name: 'Engineering KB',
			description: 'Runbooks and architecture',
			icon: '⚙️',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now
		});

		expect(isValidUuid(created.id)).toBe(true);
		expect(created.slug).toBe('engineering');
		expect(created.icon).toBe('⚙️');
		expect(created.isDefault).toBe(false);

		const found = await findWorkspaceBySlug('engineering');
		expect(found?.id).toBe(created.id);
		expect(await findWorkspaceBySlug('missing')).toBeNull();

		const list = await listAllWorkspaces();
		expect(list.map((ws) => ws.slug)).toEqual(['default', 'engineering']);

		const updated = await updateWorkspaceRecord({
			id: created.id,
			name: 'Platform Engineering',
			description: 'Updated description',
			icon: '🛠️',
			homePath: 'overview',
			showDraftsInSidebar: false,
			requireApprovalForEdits: true,
			now: new Date(Date.now() + 1000).toISOString()
		});
		expect(updated.name).toBe('Platform Engineering');
		expect(updated.homePath).toBe('overview');
		expect(updated.showDraftsInSidebar).toBe(false);
		expect(updated.requireApprovalForEdits).toBe(true);

		await deleteWorkspaceById(created.id);
		expect(await findWorkspaceBySlug('engineering')).toBeNull();
		// Deleting an unknown/invalid id is a safe no-op.
		await deleteWorkspaceById(created.id);
		await deleteWorkspaceById('not-a-uuid');
	});

	it('rejects non-object docs manifest update results instead of coercing to {}', async () => {
		try {
			await expect(
				updateWorkspaceDocsManifest('default', [] as unknown as Record<string, unknown>)
			).rejects.toThrow(/not a JSON object/);
		} finally {
			const restored = await updateWorkspaceDocsManifest('default', {});
			expect(restored).toEqual({});
		}
	});

	it('rejects duplicate workspace slugs and invalid update ids', async () => {
		await expect(
			insertWorkspace({
				slug: 'default',
				name: 'Duplicate',
				description: '',
				icon: '📚',
				homePath: 'home',
				showDraftsInSidebar: true,
				isDefault: false,
				now: new Date().toISOString()
			})
		).rejects.toThrow();

		await expect(
			updateWorkspaceRecord({
				id: 'page:not-a-uuid',
				name: 'Nope',
				description: '',
				icon: '📚',
				homePath: 'home',
				showDraftsInSidebar: true,
				requireApprovalForEdits: false,
				now: new Date().toISOString()
			})
		).rejects.toThrow(/Workspace not found/);
	});
});
