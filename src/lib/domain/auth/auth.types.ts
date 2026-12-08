import type { Permission, RbacRole } from '../rbac/rbac.types.js';

export type UserRole = string;

export interface PublicUser {
	id: string;
	email: string;
	name: string;
	role: UserRole;
	avatarColor: string;
	createdAt: string;
}

export interface AuthSessionState {
	user: PublicUser | null;
	role: RbacRole | null;
	permissions: Permission[];
	hasAnyUsers: boolean;
	passphraseEnabled: boolean;
	isPassphraseUnlocked: boolean;
	canWriteDirectly: boolean;
	canApproveEdits: boolean;
	canManageUsers: boolean;
}
