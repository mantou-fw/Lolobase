import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { insertPage } from './page.repo.js';
import {
	countAllVersions,
	deleteVersionsByPageId,
	deleteVersionsByWorkspace,
	findVersionById,
	getNextVersionNumber,
	insertPageVersion,
	listAllVersions,
	listVersionsByPageId
} from './version.repo.js';
import { insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('version.repo (PostgreSQL)', () => {
	const workspaceSlug = 'p0b-versions';
	let pageId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: workspaceSlug,
			name: 'P0B Versions',
			description: '',
			icon: '🧾',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		const page = await insertPage({
			workspaceId: workspaceSlug,
			path: 'versioned',
			title: 'Versioned Page',
			description: 'v1',
			icon: '📄',
			content: 'v1 content',
			tags: ['versions'],
			publishState: 'published',
			outboundTargets: [],
			now: new Date().toISOString(),
			reason: 'Initial version'
		});
		pageId = page.id;
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('lists, inserts, finds, and counts versions scoped to workspace', async () => {
		const seededVersions = await listVersionsByPageId(pageId, workspaceSlug);
		expect(seededVersions.length).toBe(1);
		expect(seededVersions[0].versionNumber).toBe(1);
		expect(seededVersions[0].action).toBe('created');
		expect(seededVersions[0].path).toBe('versioned');

		const v2 = await insertPageVersion({
			workspaceId: workspaceSlug,
			pageId,
			versionNumber: 2,
			action: 'updated',
			path: 'versioned',
			title: 'Versioned Page v2',
			description: 'v2',
			content: 'v2 content',
			tags: ['versions', 'v2'],
			reason: 'Second',
			createdAt: new Date().toISOString()
		});
		expect(v2.versionNumber).toBe(2);
		expect(v2.action).toBe('updated');

		expect((await listVersionsByPageId(pageId, workspaceSlug)).map((v) => v.versionNumber)).toEqual([
			2, 1
		]);
		expect(await getNextVersionNumber(pageId, workspaceSlug)).toBe(3);
		expect(await countAllVersions(workspaceSlug)).toBe(2);
		expect((await findVersionById(v2.id, workspaceSlug))?.title).toBe('Versioned Page v2');

		const all = await listAllVersions(workspaceSlug);
		expect(all.length).toBe(2);
		expect(all.every((version) => version.pageId === pageId)).toBe(true);

		// Other workspaces cannot see or manipulate these versions.
		expect(await listVersionsByPageId(pageId, 'default')).toEqual([]);
		expect(await findVersionById(v2.id, 'default')).toBeNull();
		expect(await getNextVersionNumber(pageId, 'default')).toBe(1);
		expect(await countAllVersions('default')).toBe(5);
		expect(await listAllVersions('default')).toHaveLength(5);

		await deleteVersionsByPageId(pageId, 'default');
		expect(await listVersionsByPageId(pageId, workspaceSlug)).toHaveLength(2);

		await deleteVersionsByPageId(pageId, workspaceSlug);
		expect(await listVersionsByPageId(pageId, workspaceSlug)).toEqual([]);
		expect(await countAllVersions(workspaceSlug)).toBe(0);
		await deleteVersionsByWorkspace('default');
		expect(await countAllVersions('default')).toBe(0);
	});

	it('enforces unique version numbers per page', async () => {
		const v2 = await insertPageVersion({
			workspaceId: workspaceSlug,
			pageId,
			versionNumber: 2,
			action: 'updated',
			path: 'versioned',
			title: 'Versioned Page v2',
			description: 'v2',
			content: 'v2 content',
			tags: ['versions', 'v2'],
			reason: 'Second',
			createdAt: new Date().toISOString()
		});
		expect(v2.versionNumber).toBe(2);

		await expect(
			insertPageVersion({
				workspaceId: workspaceSlug,
				pageId,
				versionNumber: 2,
				action: 'updated',
				path: 'versioned',
				title: 'Conflict',
				description: '',
				content: 'conflict',
				tags: [],
				reason: 'Conflict',
				createdAt: new Date().toISOString()
			})
		).rejects.toThrow();

		const counts = await getPool().query<{ count: number }>(
			`SELECT count(*)::int AS count FROM page_versions WHERE page_id = $1`,
			[pageId]
		);
		expect(counts.rows[0]?.count).toBe(1);
	});
});
