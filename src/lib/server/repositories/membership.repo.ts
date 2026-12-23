import { and, asc, desc, eq, isNull, or } from 'drizzle-orm';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { normalizeSegment } from '../../domain/page/page-path.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { isValidUuid } from '../db/record-id.js';
import { organizationMembers, roles, workspaceMembers, workspaces } from '../db/schema.js';
import { mapRoleRowToRbacRole } from './rbac.repo.js';
import type { WorkspaceExecutor } from './workspace-scope.js';

export interface UserWorkspaceMembership {
	workspaceId: string;
	workspaceSlug: string;
	role: RbacRole;
	joinedAt: Date;
	isDefaultWorkspace: boolean;
}

type MembershipExecutor = WorkspaceExecutor;

async function selectMemberships(
	executor: MembershipExecutor,
	userId: string
): Promise<UserWorkspaceMembership[]> {
	if (!isValidUuid(userId)) return [];
	const rows = await executor
		.select({
			workspaceId: workspaces.id,
			workspaceSlug: workspaces.slug,
			isDefaultWorkspace: workspaces.isDefault,
			joinedAt: workspaceMembers.joinedAt,
			role: roles
		})
		.from(workspaceMembers)
		.innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
		.innerJoin(
			organizationMembers,
			and(
				eq(organizationMembers.organizationId, workspaces.organizationId),
				eq(organizationMembers.userId, userId)
			)
		)
		.innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
		.where(eq(workspaceMembers.userId, userId))
		.orderBy(desc(workspaces.isDefault), asc(workspaceMembers.joinedAt));
	return rows.map((row) => ({
		workspaceId: row.workspaceId,
		workspaceSlug: row.workspaceSlug,
		role: mapRoleRowToRbacRole(row.role),
		joinedAt: row.joinedAt,
		isDefaultWorkspace: row.isDefaultWorkspace
	}));
}

export async function listUserWorkspaceMemberships(
	userId: string
): Promise<UserWorkspaceMembership[]> {
	const db = await getDb();
	return selectMemberships(db, userId);
}

export async function findUserWorkspaceMembership(
	userId: string,
	workspaceSlug: string
): Promise<UserWorkspaceMembership | null> {
	const slug = normalizeSegment(workspaceSlug);
	if (!slug || !isValidUuid(userId)) return null;
	const db = await getDb();
	const [row] = await db
		.select({
			workspaceId: workspaces.id,
			workspaceSlug: workspaces.slug,
			isDefaultWorkspace: workspaces.isDefault,
			joinedAt: workspaceMembers.joinedAt,
			role: roles
		})
		.from(workspaceMembers)
		.innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
		.innerJoin(
			organizationMembers,
			and(
				eq(organizationMembers.organizationId, workspaces.organizationId),
				eq(organizationMembers.userId, userId)
			)
		)
		.innerJoin(roles, eq(workspaceMembers.roleId, roles.id))
		.where(and(eq(workspaceMembers.userId, userId), eq(workspaces.slug, slug)))
		.limit(1);
	if (!row) return null;
	return {
		workspaceId: row.workspaceId,
		workspaceSlug: row.workspaceSlug,
		role: mapRoleRowToRbacRole(row.role),
		joinedAt: row.joinedAt,
		isDefaultWorkspace: row.isDefaultWorkspace
	};
}

/**
 * Resolves the active workspace for a signed-in user. The workspace cookie is
 * only a hint: it is honoured exclusively when the user is a member. Otherwise
 * the user's default workspace (or first membership) is used. A cookie can
 * never grant access to a workspace the user does not belong to.
 */
export async function resolveActiveWorkspaceMembership(
	userId: string,
	candidateSlug?: string | null
): Promise<UserWorkspaceMembership | null> {
	const memberships = await listUserWorkspaceMemberships(userId);
	if (memberships.length === 0) return null;
	const candidate = candidateSlug ? normalizeSegment(candidateSlug) : '';
	if (candidate) {
		const matched = memberships.find((item) => item.workspaceSlug === candidate);
		if (matched) return matched;
	}
	return (
		memberships.find((item) => item.workspaceSlug === DEFAULT_WORKSPACE_SLUG) ??
		memberships.find((item) => item.isDefaultWorkspace) ??
		memberships[0]
	);
}

async function resolveRoleIdInWorkspace(
	executor: MembershipExecutor,
	workspaceId: string,
	roleSlug: string
): Promise<string> {
	const [role] = await executor
		.select({ id: roles.id })
		.from(roles)
		.where(
			and(
				eq(roles.slug, roleSlug),
				or(isNull(roles.workspaceId), eq(roles.workspaceId, workspaceId))
			)
		)
		.orderBy(asc(roles.isSystem))
		.limit(1);
	if (!role) throw new Error(`Role "${roleSlug}" not found`);
	return role.id;
}

export async function upsertWorkspaceMember(input: {
	workspaceId: string;
	userId: string;
	roleSlug: string;
	now?: string;
}): Promise<void> {
	if (!isValidUuid(input.userId)) throw new Error('User not found');
	const db = await getDb();
	const workspaceId = input.workspaceId;
	const roleId = await resolveRoleIdInWorkspace(db, workspaceId, input.roleSlug);
	const now = input.now ? new Date(input.now) : new Date();
	await db
		.insert(workspaceMembers)
		.values({
			workspaceId,
			userId: input.userId,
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

export async function removeWorkspaceMember(
	workspaceId: string,
	userId: string
): Promise<void> {
	if (!isValidUuid(workspaceId) || !isValidUuid(userId)) return;
	const db = await getDb();
	await db
		.delete(workspaceMembers)
		.where(
			and(
				eq(workspaceMembers.workspaceId, workspaceId),
				eq(workspaceMembers.userId, userId)
			)
		);
}
