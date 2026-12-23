import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/bootstrap.js';
import { withTx } from '../db/client.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import type { Database, DbTransaction } from '../db/client.js';
import {
	organizationMembers,
	organizations,
	roles,
	users,
	workspaceMembers,
	workspaces,
	type OrganizationRow
} from '../db/schema.js';

export const DEFAULT_ORGANIZATION_ID = '00000000-0000-4000-8000-000000000001';
export const DEFAULT_ORGANIZATION_SLUG = 'default';

export type OrgExecutor = Database | DbTransaction;

export interface OrganizationSummary {
	id: string;
	name: string;
	slug: string;
	logo: string | null;
	permissionRevision: number;
	createdAt: string;
	updatedAt: string;
}

function mapOrganization(row: OrganizationRow): OrganizationSummary {
	return {
		id: row.id,
		name: row.name,
		slug: row.slug,
		logo: row.logo ?? null,
		permissionRevision: Number(row.permissionRevision) || 1,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	};
}

export async function findOrganizationBySlug(
	executor: OrgExecutor,
	slug: string = DEFAULT_ORGANIZATION_SLUG
): Promise<OrganizationRow | null> {
	const [row] = await executor
		.select()
		.from(organizations)
		.where(eq(organizations.slug, slug))
		.limit(1);
	return row ?? null;
}

export async function findOrganizationById(
	executor: OrgExecutor,
	organizationId: string
): Promise<OrganizationRow | null> {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organizationId)) {
		return null;
	}
	const [row] = await executor
		.select()
		.from(organizations)
		.where(eq(organizations.id, organizationId))
		.limit(1);
	return row ?? null;
}

/**
 * Idempotently ensures the default organization exists. Tests truncate all
 * tables between specs and rely on seeding recreating this row.
 */
export async function ensureDefaultOrganization(
	executor: OrgExecutor,
	now: Date = new Date()
): Promise<string> {
	const existing = await findOrganizationBySlug(executor, DEFAULT_ORGANIZATION_SLUG);
	if (existing) return existing.id;
	await executor
		.insert(organizations)
		.values({
			id: DEFAULT_ORGANIZATION_ID,
			name: 'Lolobase',
			slug: DEFAULT_ORGANIZATION_SLUG,
			logo: null,
			permissionRevision: 1,
			createdAt: now,
			updatedAt: now
		})
		.onConflictDoNothing({ target: organizations.slug });
	const created = await findOrganizationBySlug(executor, DEFAULT_ORGANIZATION_SLUG);
	if (!created) throw new Error('Failed to initialize default organization');
	return created.id;
}

export async function listOrganizations(executor?: OrgExecutor): Promise<OrganizationSummary[]> {
	const db = executor ?? (await getDb());
	const rows = await db
		.select()
		.from(organizations)
		.orderBy(asc(organizations.createdAt));
	return rows.map(mapOrganization);
}

export async function ensureOrganizationMember(
	executor: OrgExecutor,
	input: { organizationId?: string; userId: string; role?: 'owner' | 'admin' | 'member' }
): Promise<string> {
	const organizationId = input.organizationId ?? (await ensureDefaultOrganization(executor));
	const now = new Date();
	await executor
		.insert(organizationMembers)
		.values({
			organizationId,
			userId: input.userId,
			role: input.role ?? 'member',
			createdAt: now
		})
		.onConflictDoNothing({
			target: [organizationMembers.organizationId, organizationMembers.userId]
		});
	return organizationId;
}

export async function listOrganizationMembers(organizationId?: string): Promise<
	Array<{ id: string; organizationId: string; userId: string; role: string; createdAt: string }>
> {
	const db = await getDb();
	let orgId = organizationId;
	if (!orgId) {
		orgId = (await ensureDefaultOrganization(db)) ?? undefined;
	}
	if (!orgId) return [];
	const rows = await db
		.select()
		.from(organizationMembers)
		.where(eq(organizationMembers.organizationId, orgId));
	return rows.map((row) => ({
		id: row.id,
		organizationId: row.organizationId,
		userId: row.userId,
		role: row.role,
		createdAt: row.createdAt.toISOString()
	}));
}

export async function findOrganizationMembership(
	userId: string,
	organizationId?: string
): Promise<{ organizationId: string; role: string } | null> {
	const db = await getDb();
	const orgId = organizationId ?? (await ensureDefaultOrganization(db));
	const [row] = await db
		.select({ organizationId: organizationMembers.organizationId, role: organizationMembers.role })
		.from(organizationMembers)
		.where(
			and(
				eq(organizationMembers.userId, userId),
				eq(organizationMembers.organizationId, orgId)
			)
		)
		.limit(1);
	return row ?? null;
}

/**
 * Provisions organization membership + default-workspace RBAC membership for a
 * newly created Better Auth user. First user becomes admin/owner; later users
 * become editors/members (matching native signup semantics).
 */
export async function provisionWorkspaceForOrganization(input: {
	organizationId: string;
	organizationName?: string;
	userId: string;
	now?: Date;
}): Promise<{ workspaceId: string } | null> {
	if (!input.organizationId || !input.userId) return null;
	const now = input.now ?? new Date();
	return runWithTenantContext({ orgId: input.organizationId, source: 'default' }, () =>
		withTx(async (tx) => {
			const [existing] = await tx
				.select({ id: workspaces.id })
				.from(workspaces)
				.where(eq(workspaces.organizationId, input.organizationId))
				.limit(1);
			if (existing) return { workspaceId: existing.id };
			const [created] = await tx
				.insert(workspaces)
				.values({
					organizationId: input.organizationId,
					slug: 'default',
					name: input.organizationName || 'Workspace',
					description: '',
					icon: '📚',
					homePath: 'home',
					showDraftsInSidebar: true,
					requireApprovalForEdits: false,
					isDefault: true,
					createdAt: now,
					updatedAt: now
				})
				.returning({ id: workspaces.id });
			if (!created) return null;
			const [adminRole] = await tx
				.select({ id: roles.id })
				.from(roles)
				.where(and(eq(roles.slug, 'admin'), isNull(roles.workspaceId)))
				.limit(1);
			if (adminRole) {
				await tx
					.insert(workspaceMembers)
					.values({
						workspaceId: created.id,
						userId: input.userId,
						roleId: adminRole.id,
						joinedAt: now,
						createdAt: now,
						updatedAt: now
					})
					.onConflictDoNothing({
						target: [workspaceMembers.workspaceId, workspaceMembers.userId]
					});
			}
			return { workspaceId: created.id };
		})
	);
}

export async function provisionUserForDefaultOrganization(input: {
	userId: string;
	email?: string;
	now?: Date;
}): Promise<{ organizationId: string; workspaceId: string; role: 'admin' | 'editor' }> {
	const db = await getDb();
	const now = input.now ?? new Date();
	const organizationId = await ensureDefaultOrganization(db, now);
	const [workspace] = await db
		.select({ id: workspaces.id })
		.from(workspaces)
		.where(
			and(
				eq(workspaces.organizationId, organizationId),
				eq(workspaces.slug, 'default')
			)
		)
		.limit(1);
	const workspaceId = workspace?.id;
	if (!workspaceId) {
		return { organizationId, workspaceId: '', role: 'editor' };
	}
	const membershipRows = await db
		.select({ userId: workspaceMembers.userId })
		.from(workspaceMembers)
		.where(eq(workspaceMembers.workspaceId, workspaceId));
	const isFirst = membershipRows.length === 0;
	const role: 'admin' | 'editor' = isFirst ? 'admin' : 'editor';
	await ensureOrganizationMember(db, {
		organizationId,
		userId: input.userId,
		role: isFirst ? 'owner' : 'member'
	});
	const [roleRow] = await db
		.select({ id: roles.id })
		.from(roles)
		.where(and(eq(roles.slug, role), eq(roles.isSystem, true)))
		.limit(1);
	if (roleRow) {
		await db
			.insert(workspaceMembers)
			.values({
				workspaceId,
				userId: input.userId,
				roleId: roleRow.id,
				joinedAt: now,
				createdAt: now,
				updatedAt: now
			})
			.onConflictDoNothing({
				target: [workspaceMembers.workspaceId, workspaceMembers.userId]
			});
	}
	await db.update(users).set({ role, updatedAt: now }).where(eq(users.id, input.userId));
	return { organizationId, workspaceId, role };
}
