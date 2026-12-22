import { getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import type { AuthSessionState, PublicUser } from '../../domain/auth/auth.types.js';
import { canAccessPage, hasPermission } from '../../domain/rbac/rbac.policy.js';
import type { PageRulePermission, Permission, RbacRole } from '../../domain/rbac/rbac.types.js';
import type { AuthStatus } from '../../domain/settings/settings.types.js';
import { hasRegisteredUsers, verifyNativeAccessToken } from '../services/auth.service.js';
import { resolveRoleBySlug } from '../services/rbac.service.js';
import {
	createSessionToken,
	isPassphraseProtectionEnabled,
	SESSION_COOKIE_NAME,
	verifyAdminPassphrase,
	verifySessionToken
} from './session.js';

/**
 * Opaque native session token cookie. The legacy Surreal cookie name is still
 * accepted on read/delete so existing browser sessions migrate without leaking
 * any SurrealDB record-id assumptions into the PostgreSQL layer.
 */
export const AUTH_COOKIE_NAME = 'wiki_kb_auth_token';
export const LEGACY_SURREAL_AUTH_COOKIE_NAME = 'wiki_kb_surreal_token';

function readAuthCookieToken(cookies: {
	get(name: string): string | undefined;
}): string | undefined {
	return cookies.get(AUTH_COOKIE_NAME) ?? cookies.get(LEGACY_SURREAL_AUTH_COOKIE_NAME);
}

export interface RequestActor {
	id: string;
	name: string;
	role: string;
	rbacRole: RbacRole;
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
	event.cookies.delete(LEGACY_SURREAL_AUTH_COOKIE_NAME, { path: '/' });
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
	return resolveRoleBySlug(user.role);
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
	const [user, rbacRole] = await Promise.all([getAuthenticatedUser(), getAuthenticatedRole()]);
	if (!user || !rbacRole) {
		error(401, 'Sign in or sign up to access this wiki');
	}
	return {
		id: user.id,
		name: user.name,
		role: user.role,
		rbacRole
	};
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
