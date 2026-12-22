import {
	createHash,
	randomBytes,
	scrypt as scryptCallback,
	timingSafeEqual
} from 'node:crypto';
import { promisify } from 'node:util';
import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { PublicUser, UserRole } from '../../domain/auth/auth.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { withTx, type Database, type DbTransaction } from '../db/client.js';
import { isValidUuid } from '../db/record-id.js';
import {
	roles,
	sessions,
	users,
	workspaceMembers,
	workspaces,
	type UserRow
} from '../db/schema.js';

export interface NativeAuthResult {
	accessToken: string;
	user: PublicUser;
}

type UserExecutor = Database | DbTransaction;

const ACCESS_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const PASSWORD_KEY_LENGTH = 64;
const REGISTRATION_LOCK_KEY = 20261223;
// Valid scrypt-shaped dummy hash used to equalize sign-in timing for unknown emails.
const DUMMY_PASSWORD_HASH = `scrypt$${'0'.repeat(32)}$${'0'.repeat(PASSWORD_KEY_LENGTH * 2)}`;

const scryptAsync = promisify(scryptCallback) as (
	password: string | Buffer,
	salt: string | Buffer,
	keylen: number
) => Promise<Buffer>;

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

/** Hash a password with scrypt + per-user random salt (never stored in plaintext). */
export async function hashNativePassword(password: string): Promise<string> {
	const salt = randomBytes(16).toString('hex');
	const derived = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
	return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyNativePassword(
	password: string,
	storedHash: string | null | undefined
): Promise<boolean> {
	if (!storedHash) return false;
	const [scheme, salt, hexHash] = storedHash.split('$');
	if (scheme !== 'scrypt' || !salt || !hexHash) return false;

	let expected: Buffer;
	try {
		expected = Buffer.from(hexHash, 'hex');
	} catch {
		return false;
	}
	if (expected.length === 0) return false;

	const actual = await scryptAsync(password, salt, expected.length);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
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
	const accessToken = generateAccessToken();
	await executor.insert(sessions).values({
		workspaceId,
		userId,
		tokenHash: hashAccessToken(accessToken),
		expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_MS),
		lastSeenAt: now,
		createdAt: now
	});
	return accessToken;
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
		.select({ user: users })
		.from(workspaceMembers)
		.innerJoin(users, eq(workspaceMembers.userId, users.id))
		.innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
		.where(eq(workspaces.slug, workspaceSlug))
		.orderBy(asc(users.createdAt));
	return rows.map((row) => toPublicUser(row.user));
}

export async function findPublicUserByEmail(email: string): Promise<PublicUser | null> {
	const db = await getDb();
	const [row] = await db
		.select()
		.from(users)
		.where(eq(users.email, normalizeEmail(email)))
		.limit(1);
	return row ? toPublicUser(row) : null;
}

export async function findPublicUserById(userId: string): Promise<PublicUser | null> {
	if (!isValidUuid(userId)) return null;
	const db = await getDb();
	const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
	return row ? toPublicUser(row) : null;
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

	// Ensure schema/bootstrap has run before opening the transaction.
	await getDb();

	try {
		return await withTx(async (tx) => {
			const workspaceId = await requireWorkspaceIdBySlug(tx, DEFAULT_WORKSPACE_SLUG);
			const [created] = await tx
				.insert(users)
				.values({
					email,
					name: input.name,
					role: input.role,
					passwordHash,
					avatarColor: input.avatarColor,
					createdAt: now,
					updatedAt: now
				})
				.returning();

			if (!created) throw new Error('Failed to register user');

			const roleId = await resolveRoleIdBySlug(tx, input.role, workspaceId);
			await tx
				.insert(workspaceMembers)
				.values({
					workspaceId,
					userId: created.id,
					roleId,
					joinedAt: now,
					createdAt: now,
					updatedAt: now
				})
				.onConflictDoUpdate({
					target: [workspaceMembers.workspaceId, workspaceMembers.userId],
					set: { roleId, updatedAt: now }
				});

			const accessToken = await insertSessionToken(tx, created.id, workspaceId, now);
			return { accessToken, user: toPublicUser(created) };
		});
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
		return await withTx(async (tx) => {
			await tx.execute(sql`SELECT pg_advisory_xact_lock(${REGISTRATION_LOCK_KEY})`);
			const [countRow] = await tx
				.select({ count: sql<number>`count(*)::int` })
				.from(users);
			const role: UserRole = Number(countRow?.count ?? 0) === 0 ? 'admin' : 'editor';
			const workspaceId = await requireWorkspaceIdBySlug(tx, DEFAULT_WORKSPACE_SLUG);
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
				.returning();
			if (!created) throw new Error('Failed to register user');

			const roleId = await resolveRoleIdBySlug(tx, role, workspaceId);
			await tx
				.insert(workspaceMembers)
				.values({
					workspaceId,
					userId: created.id,
					roleId,
					joinedAt: now,
					createdAt: now,
					updatedAt: now
				})
				.onConflictDoUpdate({
					target: [workspaceMembers.workspaceId, workspaceMembers.userId],
					set: { roleId, updatedAt: now }
				});

			const accessToken = await insertSessionToken(tx, created.id, workspaceId, now);
			return { accessToken, user: toPublicUser(created) };
		});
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
	const db = await getDb();
	const normalizedEmail = normalizeEmail(email);
	const [row] = await db
		.select()
		.from(users)
		.where(eq(users.email, normalizedEmail))
		.limit(1);

	if (!row) {
		// Perform the same scrypt work for unknown emails to avoid a user-enumeration timing oracle.
		await verifyNativePassword(password, DUMMY_PASSWORD_HASH);
		throw new Error('Invalid email or password');
	}
	if (!row.passwordHash) {
		await verifyNativePassword(password, DUMMY_PASSWORD_HASH);
		throw new Error('Invalid email or password');
	}
	const passwordValid = await verifyNativePassword(password, row.passwordHash);
	if (!passwordValid) {
		throw new Error('Invalid email or password');
	}

	const now = new Date();
	// Session rows carry a workspace hint only. Authorization always resolves the
	// user's workspace_members membership; login never auto-provisions membership.
	const primaryWorkspaceId =
		(await resolvePrimaryWorkspaceId(db, row.id)) ??
		(await requireWorkspaceIdBySlug(db, DEFAULT_WORKSPACE_SLUG));
	const accessToken = await insertSessionToken(db, row.id, primaryWorkspaceId, now);
	return { accessToken, user: toPublicUser(row) };
}

export async function authenticateNativeToken(accessToken: string): Promise<PublicUser | null> {
	if (!accessToken) return null;

	try {
		const db = await getDb();
		const tokenHash = hashAccessToken(accessToken);
		const now = new Date();
		const [row] = await db
			.select({ user: users })
			.from(sessions)
			.innerJoin(users, eq(sessions.userId, users.id))
			.where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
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
		const [updated] = await tx
			.update(users)
			.set({ role, updatedAt: now })
			.where(eq(users.id, userId))
			.returning();

		if (!updated) throw new Error('User not found');

		const workspaceId = await requireWorkspaceIdBySlug(tx, workspaceSlug);
		const roleId = await resolveRoleIdBySlug(tx, role, workspaceId);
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

		return toPublicUser(updated);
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

		const memberIds = new Set<string>();
		const byGlobalRole = await tx
			.select({ userId: workspaceMembers.userId })
			.from(workspaceMembers)
			.innerJoin(users, eq(workspaceMembers.userId, users.id))
			.where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(users.role, fromRole)));
		for (const row of byGlobalRole) memberIds.add(row.userId);

		if (fromRoleId) {
			const byMembershipRole = await tx
				.select({ userId: workspaceMembers.userId })
				.from(workspaceMembers)
				.where(
					and(
						eq(workspaceMembers.workspaceId, workspaceId),
						eq(workspaceMembers.roleId, fromRoleId)
					)
				);
			for (const row of byMembershipRole) memberIds.add(row.userId);
		}

		if (memberIds.size > 0) {
			await tx
				.update(users)
				.set({ role: toRole, updatedAt: now })
				.where(
					and(eq(users.role, fromRole), inArray(users.id, [...memberIds]))
				);
		}

		if (fromRoleId) {
			await tx
				.update(workspaceMembers)
				.set({ roleId: toRoleId, updatedAt: now })
				.where(
					and(
						eq(workspaceMembers.workspaceId, workspaceId),
						eq(workspaceMembers.roleId, fromRoleId)
					)
				);
		}
	});
}
