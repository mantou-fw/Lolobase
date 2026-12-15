import { serial } from '../db/serial.js';
import type { SignInInput, SignUpInput } from '../../domain/auth/auth.schema.js';
import type { PublicUser, UserRole } from '../../domain/auth/auth.types.js';
import { findRoleBySlug } from '../repositories/rbac.repo.js';
import {
	authenticateNativeToken,
	countUsers,
	findPublicUserByEmail,
	listPublicUsers,
	signinNativeUser,
	signupNativeUser,
	updateUserRoleRecord,
	type NativeAuthResult
} from '../repositories/user.repo.js';

const AVATAR_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];

function pickAvatarColor(email: string): string {
	let hash = 0;
	for (let i = 0; i < email.length; i++) {
		hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
	}
	return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

export async function hasRegisteredUsers(): Promise<boolean> {
	return (await countUsers()) > 0;
}

// Serialize registration in the embedded server so concurrent first sign-ups
// cannot both claim the initial administrator role.
export function registerUser(input: SignUpInput): Promise<NativeAuthResult> {
	return serial('register', () => registerNextUser(input));
}

async function registerNextUser(input: SignUpInput): Promise<NativeAuthResult> {
	const existing = await findPublicUserByEmail(input.email);
	if (existing) {
		throw new Error('An account with this email already exists');
	}

	const existingCount = await countUsers();
	const role: UserRole = existingCount === 0 ? 'admin' : 'editor';

	return signupNativeUser({
		email: input.email,
		name: input.name,
		password: input.password,
		role,
		avatarColor: pickAvatarColor(input.email)
	});
}

export async function loginUser(input: SignInInput): Promise<NativeAuthResult> {
	try {
		return await signinNativeUser(input.email, input.password);
	} catch {
		throw new Error('Invalid email or password');
	}
}

export async function verifyNativeAccessToken(token: string | undefined): Promise<PublicUser | null> {
	if (!token) return null;
	return authenticateNativeToken(token);
}

export async function listAllUsers(): Promise<PublicUser[]> {
	return listPublicUsers();
}

export async function changeUserRole(userId: string, role: UserRole): Promise<PublicUser> {
	const targetRole = await findRoleBySlug(role);
	if (!targetRole) {
		throw new Error(`Role "${role}" does not exist`);
	}
	return updateUserRoleRecord(userId, targetRole.slug);
}
