import { getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import type { AuthSessionState, PublicUser } from '../../domain/auth/auth.types.js';
import { canAccessPage, hasPermission } from '../../domain/rbac/rbac.policy.js';
import type { PageRulePermission, Permission, RbacRole } from '../../domain/rbac/rbac.types.js';
import type { AuthStatus } from '../../domain/settings/settings.types.js';
import {
	findUserWorkspaceMembership,
	resolveActiveWorkspaceMembership,
	type UserWorkspaceMembership
} from '../repositories/membership.repo.js';
import { findPublicUserById } from '../repositories/user.repo.js';
import { hasRegisteredUsers, verifyNativeAccessToken } from '../services/auth.service.js';
import {
	createSessionToken,
	isPassphraseProtectionEnabled,
	SESSION_COOKIE_NAME,
	verifyAdminPassphrase,
	verifySessionToken
} from './session.js';
import { WORKSPACE_COOKIE_NAME } from './workspace-context.js';

/**
 * Native session token cookie. Browser sessions are opaque PostgreSQL-backed
 * tokens; no legacy database cookie compatibility is carried forward.
 */
export const AUTH_COOKIE_NAME = 'wiki_kb_auth_token';

function readAuthCookieToken(cookies: {
	get(name: string): string | undefined;
}): string | undefined {
	return cookies.get(AUTH_COOKIE_NAME);
}

export interface RequestActor {
	id: string;
	name: string;
	role: string;
	rbacRole: RbacRole;
	workspaceSlug?: string;
}

export interface WorkspaceAccess {
	actor: RequestActor;
	workspaceSlug: string;
	membership: UserWorkspaceMembership;
}

function actorFromMembership(
	user: PublicUser,
	membership: UserWorkspaceMembership
): WorkspaceAccess {
	return {
		workspaceSlug: membership.workspaceSlug,
		membership,
		actor: {
			id: user.id,
			name: user.name,
			// Membership role is authoritative; never fall back to global users.role.
			role: membership.role.slug,
			rbacRole: membership.role,
			workspaceSlug: membership.workspaceSlug
		}
	};
}

export function setNativeAuthCookie(accessToken: string): void {
	const event = getRequestEvent();
	event.cookies.set(AUTH_COOKIE_NAME, accessToken, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: event.url.protocol === 'https:',
		maxAge: 60 * 60 * 24 * 7
	});
}

export function clearNativeAuthCookie(): void {
	const event = getRequestEvent();
	event.cookies.delete(AUTH_COOKIE_NAME, { path: '/' });
}

export async function getAuthenticatedUser(): Promise<PublicUser | null> {
	const event = getRequestEvent();
	if (event.locals.user) return event.locals.user;
	const token = readAuthCookieToken(event.cookies);
	return verifyNativeAccessToken(token);
}

export async function getAuthenticatedRole(): Promise<RbacRole | null> {
	const event = getRequestEvent();
	if (event.locals.role) return event.locals.role;
	const user = await getAuthenticatedUser();
	if (!user) return null;
	const rawCookie = event.cookies.get(WORKSPACE_COOKIE_NAME);
	const membership = await resolveActiveWorkspaceMembership(user.id, rawCookie);
	return membership?.role ?? null;
}

export async function getActiveWorkspaceAccess(): Promise<WorkspaceAccess | null> {
	const event = getRequestEvent();
	const user = await getAuthenticatedUser();
	if (!user) return null;
	const rawCookie = event.cookies.get(WORKSPACE_COOKIE_NAME);
	const membership = await resolveActiveWorkspaceMembership(user.id, rawCookie);
	if (!membership) return null;
	event.locals.workspaceSlug = membership.workspaceSlug;
	event.locals.role = membership.role;
	return actorFromMembership(user, membership);
}

/**
 * Resolves a signed-in user's membership in an explicitly requested workspace.
 * Used by remotes that accept a client-provided workspace slug.
 */
export async function resolveWorkspaceAccess(
	userId: string,
	workspaceSlug: string
): Promise<WorkspaceAccess | null> {
	const user = await getPublicUserById(userId);
	if (!user) return null;
	const membership = await findUserWorkspaceMembership(userId, workspaceSlug);
	if (!membership) return null;
	return actorFromMembership(user, membership);
}

async function getPublicUserById(userId: string): Promise<PublicUser | null> {
	return findPublicUserById(userId);
}

export function readAuthStatus(): AuthStatus {
	const passphraseEnabled = isPassphraseProtectionEnabled();
	if (!passphraseEnabled) {
		return { passphraseEnabled: false, isAuthenticated: true };
	}

	const event = getRequestEvent();
	const token = event.cookies.get(SESSION_COOKIE_NAME);
	return {
		passphraseEnabled: true,
		isAuthenticated: verifySessionToken(token)
	};
}

export async function readAuthSessionState(): Promise<AuthSessionState> {
	const passphraseStatus = readAuthStatus();
	const [user, role, hasAnyUsers] = await Promise.all([
		getAuthenticatedUser(),
		getAuthenticatedRole(),
		hasRegisteredUsers()
	]);

	const unlocked = passphraseStatus.isAuthenticated;
	const permissions: Permission[] = user && role ? role.permissions : [];

	return {
		user,
		role,
		permissions,
		hasAnyUsers,
		passphraseEnabled: passphraseStatus.passphraseEnabled,
		isPassphraseUnlocked: unlocked,
		canWriteDirectly: Boolean(unlocked && user && hasPermission(role, 'pages:write')),
		canApproveEdits: Boolean(unlocked && user && hasPermission(role, 'approvals:review')),
		canManageUsers: Boolean(unlocked && user && hasPermission(role, 'rbac:manage'))
	};
}

export async function assertAuthenticated(): Promise<RequestActor> {
	const user = await getAuthenticatedUser();
	if (!user) {
		error(401, 'Sign in or sign up to access this wiki');
	}
	const access = await getActiveWorkspaceAccess();
	if (!access) {
		error(404, 'Not found');
	}
	return access.actor;
}

function assertPassphraseUnlocked(): void {
	const passphraseStatus = readAuthStatus();
	if (!passphraseStatus.isAuthenticated) {
		error(401, 'Passphrase authentication required to modify this wiki');
	}
}

export async function assertPermission(permission: Permission): Promise<RequestActor> {
	const actor = await assertAuthenticated();
	if (permission !== 'pages:read' && permission !== 'comments:read') {
		assertPassphraseUnlocked();
	}
	if (!hasPermission(actor.rbacRole, permission)) {
		error(403, `Missing required permission: ${permission}`);
	}
	return actor;
}

export async function assertPagePermission(
	permission: PageRulePermission,
	pagePath: string
): Promise<RequestActor> {
	const actor = await assertAuthenticated();
	if (permission !== 'pages:read') {
		assertPassphraseUnlocked();
	}
	if (!canAccessPage(actor.rbacRole, permission, pagePath)) {
		error(403, `Access denied (${permission}) for path "/${pagePath}"`);
	}
	return actor;
}

export async function assertWorkspaceAccess(workspaceSlug: string): Promise<WorkspaceAccess> {
	const user = await getAuthenticatedUser();
	if (!user) {
		error(401, 'Sign in or sign up to access this wiki');
	}
	const access = await resolveWorkspaceAccess(user.id, workspaceSlug);
	if (!access) {
		// Cross-org / non-member workspace probes resolve identically to a
		// non-existent workspace (AMB-2 / AC-E16 uniform 404 non-leak).
		error(404, 'Not found');
	}
	return access;
}

export async function assertWorkspacePermission(
	workspaceSlug: string,
	permission: Permission
): Promise<WorkspaceAccess> {
	const access = await assertWorkspaceAccess(workspaceSlug);
	if (permission !== 'pages:read' && permission !== 'comments:read') {
		assertPassphraseUnlocked();
	}
	if (!hasPermission(access.membership.role, permission)) {
		error(403, `Missing required permission: ${permission}`);
	}
	return access;
}

export async function assertWorkspacePagePermission(
	workspaceSlug: string,
	permission: PageRulePermission,
	pagePath: string
): Promise<WorkspaceAccess> {
	const access = await assertWorkspaceAccess(workspaceSlug);
	if (permission !== 'pages:read') {
		assertPassphraseUnlocked();
	}
	if (!canAccessPage(access.membership.role, permission, pagePath)) {
		error(403, `Access denied (${permission}) for path "/${pagePath}"`);
	}
	return access;
}

export async function assertWriteAuthorized(): Promise<RequestActor> {
	return assertPermission('pages:write');
}

export async function assertSignedInOrLocal(): Promise<RequestActor> {
	const actor = await assertAuthenticated();
	assertPassphraseUnlocked();
	return actor;
}

export async function assertCanApprove(): Promise<RequestActor> {
	return assertPermission('approvals:review');
}

export async function assertIsAdmin(): Promise<RequestActor> {
	return assertPermission('rbac:manage');
}

export function signInWithPassphrase(passphrase: string): boolean {
	if (!verifyAdminPassphrase(passphrase)) {
		return false;
	}
	const event = getRequestEvent();
	event.cookies.set(SESSION_COOKIE_NAME, createSessionToken(), {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: event.url.protocol === 'https:',
		maxAge: 60 * 60 * 24 * 7
	});
	return true;
}

export function signOutSession(): void {
	const event = getRequestEvent();
	event.cookies.delete(SESSION_COOKIE_NAME, { path: '/' });
}
