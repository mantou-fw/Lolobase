import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { WORKSPACE_SETTINGS_KEY } from '../db/schema.js';
import { readWorkspaceSettings, writeWorkspaceSettings } from './settings.repo.js';
import { findWorkspaceBySlug, insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('settings.repo (PostgreSQL)', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('reads seeded workspace settings and writes updates to workspace + JSONB settings', async () => {
		const initial = await readWorkspaceSettings('default');
		expect(initial.siteTitle).toBe('Wiki KB');
		expect(initial.homePath).toBe('home');
		expect(initial.showDraftsInSidebar).toBe(true);
		expect(initial.requireApprovalForEdits).toBe(false);

		const updated = await writeWorkspaceSettings(
			{
				siteTitle: 'Platform Wiki',
				siteDescription: 'Private documentation vault',
				homePath: 'start',
				showDraftsInSidebar: false,
				requireApprovalForEdits: true
			},
			'default'
		);
		expect(updated.siteTitle).toBe('Platform Wiki');
		expect(updated.siteDescription).toBe('Private documentation vault');
		expect(updated.homePath).toBe('start');
		expect(updated.showDraftsInSidebar).toBe(false);
		expect(updated.requireApprovalForEdits).toBe(true);

		const reread = await readWorkspaceSettings('default');
		expect(reread).toEqual(updated);

		const workspace = await findWorkspaceBySlug('default');
		expect(workspace).not.toBeNull();
		const rows = await getPool().query<{
			workspace_id: string;
			key: string;
			value: Record<string, unknown>;
		}>(
			`SELECT workspace_id, key, value FROM settings WHERE workspace_id = $1 AND key = $2`,
			[workspace!.id, WORKSPACE_SETTINGS_KEY]
		);
		expect(rows.rows.length).toBe(1);
		expect(rows.rows[0].workspace_id).toBe(workspace!.id);
		expect(rows.rows[0].value.siteTitle).toBe('Platform Wiki');

		const wsRow = await getPool().query<{ name: string; home_path: string; require_approval_for_edits: boolean }>(
			`SELECT name, home_path, require_approval_for_edits FROM workspaces WHERE id = $1`,
			[workspace!.id]
		);
		expect(wsRow.rows[0]).toEqual({
			name: 'Platform Wiki',
			home_path: 'start',
			require_approval_for_edits: true
		});
	});

	it('isolates settings per workspace and falls back to default for unknown slugs', async () => {
		const engineering = await insertWorkspace({
			slug: 'engineering',
			name: 'Engineering KB',
			description: 'Eng docs',
			icon: '⚙️',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});

		const engBefore = await readWorkspaceSettings('engineering');
		expect(engBefore.siteTitle).toBe('Engineering KB');
		expect(engBefore.siteDescription).toBe('Eng docs');

		const beforeDefault = await readWorkspaceSettings('default');
		const engUpdated = await writeWorkspaceSettings(
			{
				siteTitle: 'Engineering Hub',
				siteDescription: 'Scoped to engineering',
				homePath: 'runbooks',
				showDraftsInSidebar: false,
				requireApprovalForEdits: true
			},
			'engineering'
		);
		expect(engUpdated.siteTitle).toBe('Engineering Hub');

		// Default workspace settings must not be modified by the engineering write.
		expect(await readWorkspaceSettings('default')).toEqual(beforeDefault);
		expect((await readWorkspaceSettings('engineering')).siteTitle).toBe('Engineering Hub');

		const rows = await getPool().query<{ workspace_id: string }>(
			`SELECT workspace_id FROM settings WHERE key = $1 ORDER BY workspace_id`,
			[WORKSPACE_SETTINGS_KEY]
		);
		const workspaceIds = rows.rows.map((row) => row.workspace_id);
		const defaultWs = await findWorkspaceBySlug('default');
		expect(workspaceIds).toContain(engineering.id);
		expect(workspaceIds).toContain(defaultWs!.id);

		// Unknown slug falls back to the default workspace settings.
		expect(await readWorkspaceSettings('does-not-exist')).toEqual(beforeDefault);

		await expect(
			writeWorkspaceSettings(
				{
					siteTitle: 'X',
					siteDescription: '',
					homePath: 'home',
					showDraftsInSidebar: true,
					requireApprovalForEdits: false
				},
				'does-not-exist'
			)
		).rejects.toThrow(/not found/);
	});
});
