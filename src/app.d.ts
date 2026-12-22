import type { PublicUser } from '#lib/domain/auth/auth.types.js';
import type { RbacRole } from '#lib/domain/rbac/rbac.types.js';

declare global {
	namespace App {
		interface Locals {
			user: PublicUser | null;
			role: RbacRole | null;
			workspaceSlug: string | null;
		}
	}
}

export {};
