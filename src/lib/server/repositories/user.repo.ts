import type { PublicUser, UserRole } from '../../domain/auth/auth.types.js';
import { getServerConfig } from '../config/env.js';
import { getDb } from '../db/surreal/bootstrap.js';
import { runQuery } from '../db/surreal/client.js';
import { toIdString, toIsoString, toRecordId } from '../db/surreal/record-id.js';

interface RawUserRecord {
	id: unknown;
	email?: string;
	name?: string;
	role?: string;
	avatar_color?: string;
	created_at?: unknown;
}

export interface NativeAuthResult {
	accessToken: string;
	user: PublicUser;
}

function toUserRole(raw: string | undefined): UserRole {
	const trimmed = raw?.trim().toLowerCase();
	return trimmed && trimmed.length > 0 ? trimmed : 'viewer';
}

export function toPublicUser(raw: RawUserRecord): PublicUser {
	return {
		id: toIdString(raw.id),
		email: raw.email ?? '',
		name: raw.name ?? 'User',
		role: toUserRole(raw.role),
		avatarColor: raw.avatar_color || '#6366f1',
		createdAt: toIsoString(raw.created_at)
	};
}

export async function countUsers(): Promise<number> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ id: unknown }>]>(db, 'SELECT id FROM user;');
	return rows?.length ?? 0;
}

export async function listPublicUsers(): Promise<PublicUser[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawUserRecord[]]>(
		db,
		'SELECT id, email, name, role, avatar_color, created_at FROM user ORDER BY created_at ASC;'
	);
	return (rows ?? []).map(toPublicUser);
}

export async function findPublicUserByEmail(email: string): Promise<PublicUser | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawUserRecord[]]>(
		db,
		'SELECT id, email, name, role, avatar_color, created_at FROM user WHERE email = $email LIMIT 1;',
		{ email }
	);
	const first = rows?.[0];
	return first ? toPublicUser(first) : null;
}

export async function findPublicUserById(userId: string): Promise<PublicUser | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawUserRecord[]]>(
		db,
		'SELECT id, email, name, role, avatar_color, created_at FROM $id LIMIT 1;',
		{ id: toRecordId(userId) }
	);
	const first = rows?.[0];
	return first ? toPublicUser(first) : null;
}

export async function signupNativeUser(input: {
	email: string;
	name: string;
	password: string;
	role: UserRole;
	avatarColor: string;
}): Promise<NativeAuthResult> {
	const db = await getDb();
	const { dbNamespace, dbDatabase } = getServerConfig();
	const now = new Date().toISOString();
	const session = await db.newSession();

	try {
		await session.use({ namespace: dbNamespace, database: dbDatabase });
		const tokens = await session.signup({
			namespace: dbNamespace,
			database: dbDatabase,
			access: 'account',
			variables: {
				email: input.email,
				name: input.name,
				password: input.password,
				role: input.role,
				avatar_color: input.avatarColor,
				created_at: now,
				updated_at: now
			}
		});

		const rawAuth = (await session.auth()) as RawUserRecord | null;
		const user = rawAuth
			? toPublicUser(rawAuth)
			: await findPublicUserByEmail(input.email);
		if (!user || !tokens?.access) {
			throw new Error('Failed to register user via SurrealDB auth');
		}

		return { accessToken: tokens.access, user };
	} finally {
		await session.closeSession();
	}
}

export async function signinNativeUser(email: string, password: string): Promise<NativeAuthResult> {
	const db = await getDb();
	const { dbNamespace, dbDatabase } = getServerConfig();
	const session = await db.newSession();

	try {
		await session.use({ namespace: dbNamespace, database: dbDatabase });
		const tokens = await session.signin({
			namespace: dbNamespace,
			database: dbDatabase,
			access: 'account',
			variables: { email, password }
		});

		const rawAuth = (await session.auth()) as RawUserRecord | null;
		if (!rawAuth || !tokens?.access) {
			throw new Error('Invalid email or password');
		}

		return { accessToken: tokens.access, user: toPublicUser(rawAuth) };
	} finally {
		await session.closeSession();
	}
}

export async function authenticateNativeToken(accessToken: string): Promise<PublicUser | null> {
	if (!accessToken) return null;
	const db = await getDb();
	const { dbNamespace, dbDatabase } = getServerConfig();
	const session = await db.newSession();

	try {
		await session.use({ namespace: dbNamespace, database: dbDatabase });
		await session.authenticate(accessToken);
		const rawAuth = (await session.auth()) as RawUserRecord | null;
		return rawAuth ? toPublicUser(rawAuth) : null;
	} catch {
		return null;
	} finally {
		await session.closeSession();
	}
}

export async function updateUserRoleRecord(userId: string, role: UserRole): Promise<PublicUser> {
	const db = await getDb();
	const [rows] = await runQuery<[RawUserRecord[]]>(
		db,
		`UPDATE $id SET role = $role, updated_at = $now
		RETURN id, email, name, role, avatar_color, created_at;`,
		{ id: toRecordId(userId), role, now: new Date().toISOString() }
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('User not found');
	return toPublicUser(updated);
}

export async function countUsersByRole(): Promise<Map<string, number>> {
	const db = await getDb();
	const [rows] = await runQuery<[Array<{ role?: string }>]>(db, 'SELECT role FROM user;');
	const counts = new Map<string, number>();
	for (const row of rows ?? []) {
		const slug = toUserRole(row.role);
		counts.set(slug, (counts.get(slug) ?? 0) + 1);
	}
	return counts;
}

export async function reassignUsersFromRole(fromRole: string, toRole: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'UPDATE user SET role = $toRole, updated_at = $now WHERE role = $fromRole;', {
		fromRole,
		toRole,
		now: new Date().toISOString()
	});
}
