import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../../hooks.server.js';
import { hasPermission } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { handleMcpRpcMessage } from '../mcp/protocol.js';
import { findRoleBySlug } from '../repositories/rbac.repo.js';
import {
	findUserWorkspaceMembership,
	removeWorkspaceMember,
	resolveActiveWorkspaceMembership,
	upsertWorkspaceMember
} from '../repositories/membership.repo.js';
import { insertPage } from '../repositories/page.repo.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import { insertWorkspace } from '../repositories/workspace.repo.js';
import { resolveWorkspaceAccess } from './auth-guard.js';
import { buildWorkspaceCookieOptions } from './workspace-context.js';
import {
	authenticateMcpBearerToken,
	createMcpToken
} from '../services/mcp-token.service.js';
import {
	createWorkspace,
	listWorkspacesWithCountsForUser
} from '../services/workspace.service.js';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';

loadTestEnv();

function fakeEvent(token: string, workspaceSlug?: string) {
	const values = new Map<string, string>([['wiki_kb_auth_token', token]]);
	if (workspaceSlug) values.set('wiki_kb_workspace', workspaceSlug);
	return {
		url: new URL('http://localhost/home'),
		cookies: {
			get(name: string) {
				return values.get(name);
			}
		},
		locals: {
			user: null,
			role: null,
			workspaceSlug: null
		}
	};
}

describe.skipIf(!hasTestDatabaseUrl())('QA batch A: workspace membership and MCP tenant authorization', () => {
	let alice: Awaited<ReturnType<typeof signupNativeUser>>;
	let bob: Awaited<ReturnType<typeof signupNativeUser>>;
	let viewer: Awaited<ReturnType<typeof signupNativeUser>>;
	let charlie: Awaited<ReturnType<typeof signupNativeUser>>;
	let dave: Awaited<ReturnType<typeof signupNativeUser>>;
	let tenantBId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		alice = await signupNativeUser({
			email: 'tenant-alice@local.kb',
			name: 'Alice Admin',
			password: 'password123',
			role: 'admin',
			avatarColor: '#6366f1'
		});
		bob = await signupNativeUser({
			email: 'tenant-bob@local.kb',
			name: 'Bob Editor',
			password: 'password123',
			role: 'editor',
			avatarColor: '#0ea5e9'
		});
		viewer = await signupNativeUser({
			email: 'tenant-viewer@local.kb',
			name: 'Vera Viewer',
			password: 'password123',
			role: 'viewer',
			avatarColor: '#10b981'
		});
		charlie = await signupNativeUser({
			email: 'tenant-charlie@local.kb',
			name: 'Charlie Tenant B',
			password: 'password123',
			role: 'admin',
			avatarColor: '#f59e0b'
		});
		dave = await signupNativeUser({
			email: 'tenant-dave@local.kb',
			name: 'Dave Demoted Membership',
			password: 'password123',
			role: 'admin',
			avatarColor: '#ec4899'
		});

		const tenantB = await insertWorkspace({
			slug: 'tenant-b',
			name: 'Tenant B',
			description: 'Private tenant B',
			icon: '??',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		tenantBId = tenantB.id;
		await upsertWorkspaceMember({
			workspaceId: tenantB.id,
			userId: charlie.user.id,
			roleSlug: 'admin'
		});
		await insertPage({
			workspaceId: 'tenant-b',
			path: 'secret',
			title: 'Tenant B Secret',
			description: 'Only tenant B members may read this',
			icon: '',
			content: 'TOP-SECRET-TENANT-B-CONTENT',
			tags: ['secret'],
			publishState: 'published',
			outboundTargets: [],
			now: new Date().toISOString()
		});

		// Dave has global users.role=admin but a viewer membership in the default workspace.
		const viewerRole = await findRoleBySlug('viewer', 'default');
		await getPool().query(
			`UPDATE workspace_members SET role_id = $1
			 WHERE user_id = $2 AND workspace_id = (
			   SELECT id FROM workspaces WHERE slug = 'default'
			 )`,
			[viewerRole!.id, dave.user.id]
		);
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('marks the workspace cookie HttpOnly and resolves active workspace only through membership', async () => {
		expect(buildWorkspaceCookieOptions(true).httpOnly).toBe(true);
		expect(buildWorkspaceCookieOptions(false).httpOnly).toBe(true);

		const bobMemberships = await findUserWorkspaceMembership(bob.user.id, 'tenant-b');
		expect(bobMemberships).toBeNull();
		expect(await resolveWorkspaceAccess(bob.user.id, 'tenant-b')).toBeNull();
		const fallback = await resolveActiveWorkspaceMembership(bob.user.id, 'tenant-b');
		expect(fallback?.workspaceSlug).toBe('default');

		// A cookie value naming another tenant cannot switch Bob into tenant B.
		const event = fakeEvent(bob.accessToken, 'tenant-b');
		await handle({
			event: event as never,
			resolve: async () => new Response('ok')
		} as never);
		expect(event.locals.workspaceSlug).toBe('default');
		expect((event.locals.role as { slug: string } | null)?.slug).toBe('editor');
	});

	it('uses workspace_members.role_id instead of global users.role for authorization', async () => {
		const event = fakeEvent(dave.accessToken, 'default');
		await handle({
			event: event as never,
			resolve: async () => new Response('ok')
		} as never);
		const role = event.locals.role as RbacRole | null;
		expect(role?.slug).toBe('viewer');
		expect(hasPermission(role, 'pages:manage')).toBe(false);
		expect(hasPermission(role, 'rbac:manage')).toBe(false);

		const access = await resolveWorkspaceAccess(dave.user.id, 'default');
		expect(access?.membership.role.slug).toBe('viewer');
		expect(hasPermission(access?.membership.role, 'rbac:manage')).toBe(false);
	});

	it('lists only member workspaces and creates creator membership for new workspaces', async () => {
		const bobWorkspaces = await listWorkspacesWithCountsForUser(bob.user.id);
		expect(bobWorkspaces.map((item) => item.slug)).toEqual(['default']);

		const created = await createWorkspace(
			{
				slug: 'alice-space',
				name: 'Alice Space',
				description: 'Created by Alice',
				icon: '??',
				homePath: 'home',
				seedStarterPage: true
			},
			alice.user.id
		);
		expect(created.slug).toBe('alice-space');
		const aliceMembership = await findUserWorkspaceMembership(alice.user.id, 'alice-space');
		expect(aliceMembership?.role.slug).toBe('admin');
		const aliceWorkspaces = await listWorkspacesWithCountsForUser(alice.user.id);
		expect(aliceWorkspaces.map((item) => item.slug)).toContain('alice-space');
		expect(aliceWorkspaces.map((item) => item.slug)).toContain('default');

		const bobAfter = await listWorkspacesWithCountsForUser(bob.user.id);
		expect(bobAfter.map((item) => item.slug)).not.toContain('alice-space');
		expect(await resolveWorkspaceAccess(bob.user.id, 'alice-space')).toBeNull();
	});

	it('allows the tenant-B owner to use a workspace-bound token and revokes execution after membership removal', async () => {
		const issued = await createMcpToken(
			{
				name: 'Tenant B Agent',
				workspaceId: 'tenant-b',
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: charlie.user.id, name: charlie.user.name, role: 'admin' }
		);
		const auth = await authenticateMcpBearerToken(`Bearer ${issued.plaintextToken}`);
		expect(auth.ok).toBe(true);
		if (auth.ok) {
			expect(auth.context.workspaceId).toBe('tenant-b');
			const listCall = await handleMcpRpcMessage(auth.context, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name: 'list_pages', arguments: {} }
			});
			const pages = JSON.parse(
				(listCall?.result as { content: { text: string }[] }).content[0].text
			) as Array<{ path: string }>;
			expect(pages.map((page) => page.path)).toContain('secret');
			expect(pages.map((page) => page.path)).not.toContain('home');
		}

		// Removing the owner's membership blocks further token execution immediately.
		await removeWorkspaceMember(tenantBId, charlie.user.id);
		const afterRemoval = await authenticateMcpBearerToken(`Bearer ${issued.plaintextToken}`);
		expect(afterRemoval.ok).toBe(false);
		if (!afterRemoval.ok) {
			expect(afterRemoval.status).toBe(401);
			expect(afterRemoval.message).toMatch(/no longer a member/i);
		}
	});

	it('prevents users (including viewers) from creating MCP tokens for workspaces they do not belong to', async () => {
		await expect(
			createMcpToken(
				{
					name: 'Cross Tenant Attempt',
					workspaceId: 'tenant-b',
					scopes: ['mcp:read', 'pages:read'],
					expirationPreset: '1h',
					customExpiresAt: ''
				},
				{ id: bob.user.id, name: bob.user.name, role: 'editor' }
			)
		).rejects.toThrow(/do not have access to workspace "tenant-b"/);

		await expect(
			createMcpToken(
				{
					name: 'Viewer Cross Tenant Attempt',
					workspaceId: 'tenant-b',
					scopes: ['mcp:read', 'pages:read'],
					expirationPreset: '1h',
					customExpiresAt: ''
				},
				{ id: viewer.user.id, name: viewer.user.name, role: 'viewer' }
			)
		).rejects.toThrow(/do not have access to workspace "tenant-b"/);

		// A member can still issue a token confined to their own workspace.
		const ownToken = await createMcpToken(
			{
				name: 'Bob Default Agent',
				workspaceId: 'default',
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: bob.user.id, name: bob.user.name, role: 'editor' }
		);
		const ownAuth = await authenticateMcpBearerToken(`Bearer ${ownToken.plaintextToken}`);
		expect(ownAuth.ok).toBe(true);
		if (ownAuth.ok) {
			expect(ownAuth.context.workspaceId).toBe('default');
		}
	});
});
