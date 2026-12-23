import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAuthPool, getPool } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { findWorkspaceBySlug, insertWorkspace } from './workspace.repo.js';
import {
	authenticateNativeToken,
	countUsers,
	countUsersByRole,
	findPublicUserByEmail,
	findPublicUserById,
	listPublicUsers,
	reassignUsersFromRole,
	signinNativeUser,
	signupNativeUser,
	updateUserRoleRecord
} from './user.repo.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('user.repo (PostgreSQL)', () => {
	let defaultWorkspaceId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		defaultWorkspaceId = (await findWorkspaceBySlug('default'))!.id;
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('signs up the first user as admin with hashed password, membership, and session', async () => {
		expect(await countUsers()).toBe(0);
		expect(await listPublicUsers()).toEqual([]);

		const result = await signupNativeUser({
			email: 'Alice@Local.KB',
			name: 'Alice Admin',
			password: 'password123',
			role: 'admin',
			avatarColor: '#6366f1'
		});

		expect(isValidUuid(result.user.id)).toBe(true);
		expect(result.user.email).toBe('alice@local.kb');
		expect(result.user.role).toBe('admin');
		expect(result.accessToken.startsWith('lolo_')).toBe(true);
		expect(JSON.stringify(result.user)).not.toContain('password123');

		const dbUser = await getAuthPool().query<{ password_hash: string }>(
			`SELECT password_hash FROM users WHERE id = $1`,
			[result.user.id]
		);
		expect(dbUser.rows[0]?.password_hash).toMatch(/^scrypt\$/);
		expect(dbUser.rows[0]?.password_hash).not.toContain('password123');

		const membership = await getPool().query<{
			workspace_id: string;
			role_id: string;
		}>(
			`SELECT wm.workspace_id, wm.role_id
			 FROM workspace_members wm
			 JOIN roles r ON r.id = wm.role_id
			 WHERE wm.user_id = $1 AND r.slug = 'admin'`,
			[result.user.id]
		);
		expect(membership.rows[0]?.workspace_id).toBe(defaultWorkspaceId);
		expect(membership.rows[0]?.role_id).toBeTruthy();

		const session = await getAuthPool().query<{
			workspace_id: string;
			token_hash: string;
			expires_at: Date;
		}>(
			`SELECT workspace_id, token_hash, expires_at FROM sessions WHERE user_id = $1`,
			[result.user.id]
		);
		expect(session.rows.length).toBe(1);
		expect(session.rows[0].workspace_id).toBe(defaultWorkspaceId);
		expect(session.rows[0].token_hash).not.toBe(result.accessToken);
		expect(session.rows[0].token_hash).toBeTruthy();
		expect(session.rows[0].expires_at.getTime()).toBeGreaterThan(Date.now());
	});

	it('registers additional users, rejects duplicate emails, and logs in with session tokens', async () => {
		const bob = await signupNativeUser({
			email: 'bob@local.kb',
			name: 'Bob Editor',
			password: 'password456',
			role: 'editor',
			avatarColor: '#0ea5e9'
		});
		expect(bob.user.role).toBe('editor');
		expect(await countUsers()).toBe(2);

		await expect(
			signupNativeUser({
				email: 'BOB@LOCAL.KB',
				name: 'Duplicate Bob',
				password: 'password789',
				role: 'editor',
				avatarColor: '#0ea5e9'
			})
		).rejects.toThrow(/already exists/);

		const signedIn = await signinNativeUser('BOB@LOCAL.KB', 'password456');
		expect(signedIn.user.id).toBe(bob.user.id);
		expect(signedIn.accessToken).not.toBe(bob.accessToken);

		await expect(signinNativeUser('bob@local.kb', 'wrong-password')).rejects.toThrow(
			/Invalid email or password/
		);
		await expect(signinNativeUser('nobody@local.kb', 'password456')).rejects.toThrow(
			/Invalid email or password/
		);

		const verified = await authenticateNativeToken(signedIn.accessToken);
		expect(verified?.id).toBe(bob.user.id);
		expect(verified?.email).toBe('bob@local.kb');
		expect(await authenticateNativeToken('tampered-token')).toBeNull();
		expect(await authenticateNativeToken('')).toBeNull();

		const foundByEmail = await findPublicUserByEmail('BOB@local.kb');
		expect(foundByEmail?.id).toBe(bob.user.id);
		expect(await findPublicUserByEmail('missing@local.kb')).toBeNull();
		expect((await findPublicUserById(bob.user.id))?.email).toBe('bob@local.kb');
		expect(await findPublicUserById('not-a-uuid')).toBeNull();
		expect(await findPublicUserById('00000000-0000-4000-8000-000000000000')).toBeNull();
	});

	it('lists workspace members, updates roles, counts usage, and reassigns roles safely', async () => {
		const users = await listPublicUsers();
		expect(users.map((user) => user.email)).toEqual(['alice@local.kb', 'bob@local.kb']);
		const bob = users.find((user) => user.email === 'bob@local.kb')!;

		const updated = await updateUserRoleRecord(bob.id, 'viewer');
		expect(updated.role).toBe('viewer');

		const dbRole = await getPool().query<{ role: string }>(
			`SELECT role FROM users WHERE id = $1`,
			[bob.id]
		);
		// users.role is legacy global shorthand and must not be overwritten by a workspace membership change.
		expect(dbRole.rows[0]?.role).toBe('editor');
		const membershipRole = await getPool().query<{ slug: string }>(
			`SELECT r.slug FROM workspace_members wm
			 JOIN roles r ON r.id = wm.role_id
			 WHERE wm.user_id = $1 AND wm.workspace_id = $2`,
			[bob.id, defaultWorkspaceId]
		);
		expect(membershipRole.rows[0]?.slug).toBe('viewer');

		const counts = await countUsersByRole('default');
		expect(counts.get('admin')).toBe(1);
		expect(counts.get('viewer')).toBe(1);
		expect(counts.get('editor') ?? 0).toBe(0);

		// A different workspace sees no users until they are members there.
		await insertWorkspace({
			slug: 'engineering',
			name: 'Engineering KB',
			description: '',
			icon: '⚙️',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		expect(await listPublicUsers('engineering')).toEqual([]);
		expect((await countUsersByRole('engineering')).size).toBe(0);

		// reassignUsersFromRole updates only workspace members and their memberships.
		await updateUserRoleRecord(bob.id, 'editor');
		await reassignUsersFromRole('editor', 'viewer', 'default');
		const bobAfter = await findPublicUserById(bob.id);
		expect(bobAfter?.role).toBe('editor');
		const membershipAfter = await getPool().query<{ slug: string }>(
			`SELECT r.slug FROM workspace_members wm
			 JOIN roles r ON r.id = wm.role_id
			 WHERE wm.user_id = $1 AND wm.workspace_id = $2`,
			[bob.id, defaultWorkspaceId]
		);
		expect(membershipAfter.rows[0]?.slug).toBe('viewer');

		// Role assignment in another workspace must not affect default membership or global users.role.
		const engineering = await findWorkspaceBySlug('engineering');
		await updateUserRoleRecord(bob.id, 'admin', 'engineering');
		const engMembership = await getPool().query<{ slug: string }>(
			`SELECT r.slug FROM workspace_members wm
			 JOIN roles r ON r.id = wm.role_id
			 WHERE wm.user_id = $1 AND wm.workspace_id = $2`,
			[bob.id, engineering!.id]
		);
		expect(engMembership.rows[0]?.slug).toBe('admin');
		const defaultMembershipStill = await getPool().query<{ slug: string }>(
			`SELECT r.slug FROM workspace_members wm
			 JOIN roles r ON r.id = wm.role_id
			 WHERE wm.user_id = $1 AND wm.workspace_id = $2`,
			[bob.id, defaultWorkspaceId]
		);
		expect(defaultMembershipStill.rows[0]?.slug).toBe('viewer');
		const globalRoleStill = await getPool().query<{ role: string }>(
			`SELECT role FROM users WHERE id = $1`,
			[bob.id]
		);
		expect(globalRoleStill.rows[0]?.role).toBe('editor');

		await expect(updateUserRoleRecord('not-a-uuid', 'viewer')).rejects.toThrow(/User not found/);
		await expect(
			updateUserRoleRecord('00000000-0000-4000-8000-000000000000', 'viewer')
		).rejects.toThrow(/User not found/);
	});
});
