import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import {
	deleteRoleById,
	findRoleBySlug,
	insertRole,
	listAllRoles,
	updateRoleRecord
} from './rbac.repo.js';
import { findWorkspaceBySlug, insertWorkspace } from './workspace.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('rbac.repo (PostgreSQL)', () => {
	let defaultWorkspaceId = '';
	let engineeringWorkspaceId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		defaultWorkspaceId = (await findWorkspaceBySlug('default'))!.id;
		const engineering = await insertWorkspace({
			slug: 'engineering',
			name: 'Engineering KB',
			description: '',
			icon: '⚙️',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		engineeringWorkspaceId = engineering.id;
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('lists seeded global system roles and resolves by slug', async () => {
		const roles = await listAllRoles('default');
		expect(roles.map((role) => role.slug)).toEqual(
			expect.arrayContaining(['admin', 'editor', 'reviewer', 'viewer'])
		);
		expect(roles.length).toBe(4);
		expect(roles.every((role) => role.isSystem)).toBe(true);
		expect(roles.every((role) => isValidUuid(role.id))).toBe(true);

		const admin = await findRoleBySlug('admin', 'default');
		expect(admin?.permissions).toContain('rbac:manage');
		expect(admin?.pageRules).toEqual([]);
		expect(await findRoleBySlug('missing-role', 'default')).toBeNull();
	});

	it('creates, updates, and deletes workspace-scoped custom roles', async () => {
		const created = await insertRole({
			slug: 'docs-guest',
			name: 'Docs Guest',
			description: 'Read-only docs access',
			permissions: ['pages:read', 'comments:read'],
			pageRules: [
				{
					match: 'subtree',
					path: 'architecture',
					effect: 'deny',
					permissions: ['pages:read']
				}
			],
			isSystem: false,
			now: new Date().toISOString()
		});
		expect(isValidUuid(created.id)).toBe(true);
		expect(created.slug).toBe('docs-guest');
		expect(created.isSystem).toBe(false);

		const dbRole = await getPool().query<{ workspace_id: string }>(
			`SELECT workspace_id FROM roles WHERE id = $1`,
			[created.id]
		);
		expect(dbRole.rows[0]?.workspace_id).toBe(defaultWorkspaceId);

		const found = await findRoleBySlug('docs-guest', 'default');
		expect(found?.id).toBe(created.id);
		expect(found?.pageRules.length).toBe(1);
		expect((await listAllRoles('default')).some((role) => role.slug === 'docs-guest')).toBe(true);

		const updated = await updateRoleRecord({
			id: created.id,
			name: 'Docs Guest Updated',
			description: 'Updated',
			permissions: ['pages:read', 'comments:read', 'approvals:submit'],
			pageRules: [],
			now: new Date().toISOString()
		});
		expect(updated.name).toBe('Docs Guest Updated');
		expect(updated.permissions).toContain('approvals:submit');
		expect(updated.pageRules).toEqual([]);

		await deleteRoleById(created.id, 'default');
		expect(await findRoleBySlug('docs-guest', 'default')).toBeNull();
	});

	it('prevents cross-workspace access to custom roles while keeping system roles shared', async () => {
		const customDefault = await insertRole({
			slug: 'default-only',
			name: 'Default Only',
			description: '',
			permissions: ['pages:read'],
			pageRules: [],
			isSystem: false,
			now: new Date().toISOString()
		});
		const customEng = await insertRole({
			slug: 'engineering-only',
			name: 'Engineering Only',
			description: '',
			permissions: ['pages:read'],
			pageRules: [],
			isSystem: false,
			workspaceSlug: 'engineering',
			now: new Date().toISOString()
		});
		expect(customEng.slug).toBe('engineering-only');

		const engDb = await getPool().query<{ workspace_id: string }>(
			`SELECT workspace_id FROM roles WHERE id = $1`,
			[customEng.id]
		);
		expect(engDb.rows[0]?.workspace_id).toBe(engineeringWorkspaceId);

		expect(await findRoleBySlug('default-only', 'engineering')).toBeNull();
		expect(await findRoleBySlug('engineering-only', 'default')).toBeNull();
		expect(await findRoleBySlug('engineering-only', 'engineering')).not.toBeNull();

		const defaultList = await listAllRoles('default');
		const engList = await listAllRoles('engineering');
		expect(defaultList.some((role) => role.slug === 'default-only')).toBe(true);
		expect(defaultList.some((role) => role.slug === 'engineering-only')).toBe(false);
		expect(engList.some((role) => role.slug === 'engineering-only')).toBe(true);
		expect(engList.some((role) => role.slug === 'default-only')).toBe(false);
		// Global system roles are still visible in every workspace.
		expect(defaultList.some((role) => role.slug === 'viewer')).toBe(true);
		expect(engList.some((role) => role.slug === 'viewer')).toBe(true);

		// Cross-workspace update/delete attempts must not affect the other tenant's role.
		await expect(
			updateRoleRecord({
				id: customDefault.id,
				name: 'Hijacked',
				description: '',
				permissions: ['pages:read'],
				pageRules: [],
				now: new Date().toISOString(),
				workspaceSlug: 'engineering'
			})
		).rejects.toThrow(/Role not found/);
		await deleteRoleById(customDefault.id, 'engineering');
		expect(await findRoleBySlug('default-only', 'default')).not.toBeNull();

		// System roles cannot be deleted by id; custom delete remains scoped.
		const viewer = await findRoleBySlug('viewer', 'default');
		await deleteRoleById(viewer!.id, 'default');
		expect(await findRoleBySlug('viewer', 'default')).not.toBeNull();
	});
});
