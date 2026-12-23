import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { PublicUser, UserRole } from '../../domain/auth/auth.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { getAuthDb, withTx, type Database, type DbTransaction } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import {
	accounts,
	roles,
	sessions,
	users,
	workspaceMembers,
	workspaces,
	type UserRow
} from '../db/schema.js';
import { ensureOrganizationMember } from './organization.repo.js';
import {
	DUMMY_PASSWORD_HASH,
	hashNativePassword,
	verifyNativePassword
} from '../security/password.js';

export interface NativeAuthResult {
	accessToken: string;
	user: PublicUser;
}

type UserExecutor = Database | DbTransaction;

const ACCESS_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const REGISTRATION_LOCK_KEY = 20261223;

export { hashNativePassword, verifyNativePassword } from '../security/password.js';
function normalizeEmail(email: string): string {
	return email.trim().toLowerCase();
}

function toUserRole(raw: string | undefined): UserRole {
	const trimmed = raw?.trim().toLowerCase();
	return trimmed && trimmed.length > 0 ? trimmed : 'viewer';
}

function toDate(value: string | Date): Date {
	const parsed = value instanceof Date ? value : new Date(value);
	return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

export function toPublicUser(
	row: Pick<UserRow, 'id' | 'email' | 'name' | 'role' | 'avatarColor' | 'createdAt'>
): PublicUser {
	return {
		id: row.id,
		email: row.email,
		name: row.name,
		role: toUserRole(row.role),
		avatarColor: row.avatarColor || '#6366f1',
		createdAt: row.createdAt.toISOString()
	};
}

function hashAccessToken(token: string): string {
	return createHash('sha256').update(token, 'utf8').digest('hex');
}

function generateAccessToken(): string {
	return `lolo_${randomBytes(32).toString('base64url')}`;
}

function isUniqueViolation(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const candidate = error as { code?: string; cause?: unknown };
	if (candidate.code === '23505') return true;
	return candidate.cause ? isUniqueViolation(candidate.cause) : false;
}

async function resolveWorkspaceIdBySlug(
	executor: UserExecutor,
	slug: string
): Promise<string | null> {
	const [row] = await executor
		.select({ id: workspaces.id })
		.from(workspaces)
		.where(eq(workspaces.slug, slug))
		.limit(1);
	return row?.id ?? null;
}

async function requireWorkspaceIdBySlug(
	executor: UserExecutor,
	slug: string
): Promise<string> {
	const workspaceId = await resolveWorkspaceIdBySlug(executor, slug);
	if (!workspaceId) {
		throw new Error(
			slug === DEFAULT_WORKSPACE_SLUG
				? 'Default workspace is not initialized'
				: `Workspace "${slug}" not found`
		);
	}
	return workspaceId;
}

async function resolveRoleIdBySlug(
	executor: UserExecutor,
	slug: string,
	workspaceId: string
): Promise<string | null> {
	const [row] = await executor
		.select({ id: roles.id })
		.from(roles)
		.where(
			and(
				eq(roles.slug, slug),
				or(isNull(roles.workspaceId), eq(roles.workspaceId, workspaceId))
			)
		)
		.limit(1);
	return row?.id ?? null;
}

async function resolvePrimaryWorkspaceId(
	executor: UserExecutor,
	userId: string
): Promise<string | null> {
	const [membership] = await executor
		.select({ workspaceId: workspaceMembers.workspaceId })
		.from(workspaceMembers)
		.where(eq(workspaceMembers.userId, userId))
		.orderBy(asc(workspaceMembers.joinedAt))
		.limit(1);
	return membership?.workspaceId ?? null;
}

async function insertSessionToken(
	executor: UserExecutor,
	userId: string,
	workspaceId: string,
	now: Date
): Promise<string> {
	void executor;
	const accessToken = generateAccessToken();
	const authDb = getAuthDb();
	await authDb.insert(sessions).values({
		workspaceId,
		userId,
		tokenHash: hashAccessToken(accessToken),
		expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_MS),
		lastSeenAt: now,
		createdAt: now,
		legacySession: false
	});
	return accessToken;
}

async function insertCredentialAccount(
	_executor: UserExecutor,
	userId: string,
	passwordHash: string,
	now: Date
): Promise<void> {
	const authDb = getAuthDb();
	await authDb
		.insert(accounts)
		.values({
			accountId: userId,
			providerId: 'credential',
			userId,
			password: passwordHash,
			createdAt: now,
			updatedAt: now
		})
		.onConflictDoNothing({ target: [accounts.providerId, accounts.accountId] });
}

const PUBLIC_USER_COLUMNS = {
	id: users.id,
	email: users.email,
	name: users.name,
	role: users.role,
	avatarColor: users.avatarColor,
	createdAt: users.createdAt
};

async function insertUserViaAppRole(
	executor: UserExecutor,
	values: {
		email: string;
		name: string;
		role: UserRole;
		avatarColor: string;
		createdAt: Date;
		updatedAt: Date;
	}
): Promise<PublicUser> {
	const [created] = await executor
		.insert(users)
		.values({
			email: values.email,
			name: values.name,
			role: values.role,
			avatarColor: values.avatarColor,
			createdAt: values.createdAt,
			updatedAt: values.updatedAt
		})
		.returning(PUBLIC_USER_COLUMNS);
	if (!created) throw new Error('Failed to register user');
	return toPublicUser(created);
}

export async function countUsers(): Promise<number> {
	const db = await getDb();
	const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(users);
	return Number(row?.count ?? 0);
}

/**
 * Lists members of a workspace (defaults to the default workspace), joining
 * workspace_members by workspace_id so users from other tenants are excluded.
 */
export async function listPublicUsers(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicUser[]> {
	const db = await getDb();
	const rows = await db
		.select({ user: PUBLIC_USER_COLUMNS, roleSlug: roles.slug })
		.from(workspaceMembers)
		.innerJoin(users, eq(workspaceMembers.userId, users.id))
		.innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
		.leftJoin(roles, eq(workspaceMembers.roleId, roles.id))
		.where(eq(workspaces.slug, workspaceSlug))
		.orderBy(asc(users.createdAt));
	return rows.map((row) =>
		toPublicUser({ ...row.user, role: row.roleSlug ?? row.user.role })
	);
}

export async function findPublicUserByEmail(email: string): Promise<PublicUser | null> {
	const db = await getDb();
	const [row] = await db
		.select(PUBLIC_USER_COLUMNS)
		.from(users)
		.where(eq(users.email, normalizeEmail(email)))
		.limit(1);
	return row ? toPublicUser(row) : null;
}

export async function findPublicUserById(userId: string): Promise<PublicUser | null> {
	if (!isValidUuid(userId)) return null;
	const db = await getDb();
	const [row] = await db
		.select(PUBLIC_USER_COLUMNS)
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	return row ? toPublicUser(row) : null;
}

async function createCredentialUserViaAuthRole(values: {
	email: string;
	name: string;
	role: UserRole;
	avatarColor: string;
	passwordHash: string;
	now: Date;
}): Promise<PublicUser> {
	const authDb = getAuthDb();
	const created = await authDb.transaction(async (tx) => {
		const [row] = await tx
			.insert(users)
			.values({
				email: values.email,
				name: values.name,
				role: values.role,
				passwordHash: values.passwordHash,
				avatarColor: values.avatarColor,
				createdAt: values.now,
				updatedAt: values.now
			})
			.returning(PUBLIC_USER_COLUMNS);
		if (!row) throw new Error('Failed to register user');
		await tx
			.insert(accounts)
			.values({
				accountId: row.id,
				providerId: 'credential',
				userId: row.id,
				password: values.passwordHash,
				createdAt: values.now,
				updatedAt: values.now
			})
			.onConflictDoNothing({ target: [accounts.providerId, accounts.accountId] });
		return row;
	});
	return toPublicUser(created);
}

export async function signupNativeUser(input: {
	email: string;
	name: string;
	password: string;
	role: UserRole;
	avatarColor: string;
}): Promise<NativeAuthResult> {
	const email = normalizeEmail(input.email);
	const passwordHash = await hashNativePassword(input.password);
	const now = new Date();

	// Ensure schema/bootstrap has run before opening transactions.
	await getDb();

	try {
		const user = await createCredentialUserViaAuthRole({
			email,
			name: input.name,
			role: input.role,
			avatarColor: input.avatarColor,
			passwordHash,
			now
		});
		const workspaceId = await withTx(async (tx) => {
			const wsId = await requireWorkspaceIdBySlug(tx, DEFAULT_WORKSPACE_SLUG);
			const roleId = await resolveRoleIdBySlug(tx, input.role, wsId);
			await tx
				.insert(workspaceMembers)
				.values({
					workspaceId: wsId,
					userId: user.id,
					roleId,
					joinedAt: now,
					createdAt: now,
					updatedAt: now
				})
				.onConflictDoUpdate({
					target: [workspaceMembers.workspaceId, workspaceMembers.userId],
					set: { roleId, updatedAt: now }
				});
			await ensureOrganizationMember(tx, {
				userId: user.id,
				role: input.role === 'admin' ? 'owner' : 'member'
			});
			return wsId;
		});
		const accessToken = await insertSessionToken(undefined as never, user.id, workspaceId, now);
		return { accessToken, user };
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new Error('An account with this email already exists');
		}
		throw error;
	}
}

/**
 * First-user-safe registration: an xact advisory lock serializes concurrent
 * signups so only one first account can be auto-promoted to admin.
 */
export async function registerNativeUser(input: {
	email: string;
	name: string;
	password: string;
	avatarColor: string;
}): Promise<NativeAuthResult> {
	const email = normalizeEmail(input.email);
	const passwordHash = await hashNativePassword(input.password);
	const now = new Date();
	await getDb();

	try {
		const authDb = getAuthDb();
		const registered = await authDb.transaction(async (tx) => {
			await tx.execute(sql`SELECT pg_advisory_xact_lock(${REGISTRATION_LOCK_KEY})`);
			const [countRow] = await tx
				.select({ count: sql<number>`count(*)::int` })
				.from(users);
			const role: UserRole = Number(countRow?.count ?? 0) === 0 ? 'admin' : 'editor';
			const [created] = await tx
				.insert(users)
				.values({
					email,
					name: input.name,
					role,
					passwordHash,
					avatarColor: input.avatarColor,
					createdAt: now,
					updatedAt: now
				})
				.returning(PUBLIC_USER_COLUMNS);
			if (!created) throw new Error('Failed to register user');
			await tx
				.insert(accounts)
				.values({
					accountId: created.id,
					providerId: 'credential',
					userId: created.id,
					password: passwordHash,
					createdAt: now,
					updatedAt: now
				})
				.onConflictDoNothing({ target: [accounts.providerId, accounts.accountId] });
			return { user: toPublicUser(created), role };
		});
		const user = registered.user;
		const workspaceId = await withTx(async (tx) => {
			const wsId = await requireWorkspaceIdBySlug(tx, DEFAULT_WORKSPACE_SLUG);
			const roleId = await resolveRoleIdBySlug(tx, registered.role, wsId);
			await tx
				.insert(workspaceMembers)
				.values({
					workspaceId: wsId,
					userId: user.id,
					roleId,
					joinedAt: now,
					createdAt: now,
					updatedAt: now
				})
				.onConflictDoUpdate({
					target: [workspaceMembers.workspaceId, workspaceMembers.userId],
					set: { roleId, updatedAt: now }
				});
			await ensureOrganizationMember(tx, {
				userId: user.id,
				role: registered.role === 'admin' ? 'owner' : 'member'
			});
			return wsId;
		});
		const accessToken = await insertSessionToken(undefined as never, user.id, workspaceId, now);
		return { accessToken, user };
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new Error('An account with this email already exists');
		}
		throw error;
	}
}

export async function signinNativeUser(
	email: string,
	password: string
): Promise<NativeAuthResult> {
	const authDb = getAuthDb();
	const normalizedEmail = normalizeEmail(email);
	const [row] = await authDb
		.select()
		.from(users)
		.where(eq(users.email, normalizedEmail))
		.limit(1);

	if (!row) {
		// Perform the same scrypt work for unknown emails to avoid a user-enumeration timing oracle.
		await verifyNativePassword(password, DUMMY_PASSWORD_HASH);
		throw new Error('Invalid email or password');
	}
	let effectiveHash = row.passwordHash;
	if (!effectiveHash) {
		const [credential] = await authDb
			.select({ password: accounts.password })
			.from(accounts)
			.where(
				and(eq(accounts.userId, row.id), eq(accounts.providerId, 'credential'))
			)
			.limit(1);
		effectiveHash = credential?.password ?? '';
	}
	if (!effectiveHash) {
		await verifyNativePassword(password, DUMMY_PASSWORD_HASH);
		throw new Error('Invalid email or password');
	}
	const passwordValid = await verifyNativePassword(password, effectiveHash);
	if (!passwordValid) {
		throw new Error('Invalid email or password');
	}

	const now = new Date();
	// Session rows carry a workspace hint only. Authorization always resolves the
	// user's workspace_members membership; login never auto-provisions membership.
	const db = await getDb();
	const primaryWorkspaceId =
		(await resolvePrimaryWorkspaceId(db, row.id)) ??
		(await requireWorkspaceIdBySlug(db, DEFAULT_WORKSPACE_SLUG));
	const accessToken = await insertSessionToken(undefined as never, row.id, primaryWorkspaceId, now);
	return { accessToken, user: toPublicUser(row) };
}

export async function authenticateNativeToken(accessToken: string): Promise<PublicUser | null> {
	if (!accessToken) return null;

	try {
		const db = getAuthDb();
		const tokenHash = hashAccessToken(accessToken);
		const now = new Date();
		const [row] = await db
			.select({
				user: PUBLIC_USER_COLUMNS
			})
			.from(sessions)
			.innerJoin(users, eq(sessions.userId, users.id))
			.where(
				and(
					eq(sessions.tokenHash, tokenHash),
					gt(sessions.expiresAt, now),
					eq(sessions.legacySession, false)
				)
			)
			.limit(1);

		if (!row) return null;
		await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.tokenHash, tokenHash));
		return toPublicUser(row.user);
	} catch {
		return null;
	}
}

export async function updateUserRoleRecord(
	userId: string,
	role: UserRole,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicUser> {
	if (!isValidUuid(userId)) {
		throw new Error('User not found');
	}

	await getDb();
	return withTx(async (tx) => {
		const now = new Date();
		const [existing] = await tx
			.select(PUBLIC_USER_COLUMNS)
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);
		if (!existing) throw new Error('User not found');

		const workspaceId = await requireWorkspaceIdBySlug(tx, workspaceSlug);
		const roleId = await resolveRoleIdBySlug(tx, role, workspaceId);
		if (!roleId) throw new Error(`Role "${role}" not found`);
		const [membership] = await tx
			.update(workspaceMembers)
			.set({ roleId, updatedAt: now })
			.where(
				and(
					eq(workspaceMembers.workspaceId, workspaceId),
					eq(workspaceMembers.userId, userId)
				)
			)
			.returning({ id: workspaceMembers.id });

		if (!membership) {
			await tx
				.insert(workspaceMembers)
				.values({
					workspaceId,
					userId,
					roleId,
					joinedAt: now,
					createdAt: now,
					updatedAt: now
				})
				.onConflictDoUpdate({
					target: [workspaceMembers.workspaceId, workspaceMembers.userId],
					set: { roleId, updatedAt: now }
				});
		}

		// users.role is only a legacy global shorthand; workspace_members.role_id is
		// authoritative and changing one workspace must not mutate other tenants.
		return toPublicUser({ ...existing, role });
	});
}

export async function countUsersByRole(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<Map<string, number>> {
	const db = await getDb();
	const rows = await db
		.select({
			role: roles.slug,
			count: sql<number>`count(*)::int`
		})
		.from(workspaceMembers)
		.innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
		.innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
		.where(eq(workspaces.slug, workspaceSlug))
		.groupBy(roles.slug);

	const counts = new Map<string, number>();
	for (const row of rows) {
		const slug = toUserRole(row.role);
		counts.set(slug, (counts.get(slug) ?? 0) + Number(row.count));
	}
	return counts;
}

export async function reassignUsersFromRole(
	fromRole: string,
	toRole: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	await getDb();
	await withTx(async (tx) => {
		const now = new Date();
		const workspaceId = await requireWorkspaceIdBySlug(tx, workspaceSlug);
		const fromRoleId = await resolveRoleIdBySlug(tx, fromRole, workspaceId);
		const toRoleId = await resolveRoleIdBySlug(tx, toRole, workspaceId);
		if (!fromRoleId) return;
		if (!toRoleId) throw new Error(`Role "${toRole}" not found`);

		// Only mutate workspace_members for this workspace; never touch global
		// users.role or memberships in other workspaces.
		await tx
			.update(workspaceMembers)
			.set({ roleId: toRoleId, updatedAt: now })
			.where(
				and(
					eq(workspaceMembers.workspaceId, workspaceId),
					eq(workspaceMembers.roleId, fromRoleId)
				)
			);
	});
}
