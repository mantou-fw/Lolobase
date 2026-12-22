import { and, asc, desc, eq, isNull, or, type SQL } from 'drizzle-orm';
import { pageAccessRuleSchema } from '../../domain/rbac/rbac.schema.js';
import {
	ALL_PERMISSIONS,
	type PageAccessRule,
	type Permission,
	type RbacRole
} from '../../domain/rbac/rbac.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { isValidUuid } from '../db/record-id.js';
import { roles, workspaces, type RoleRow } from '../db/schema.js';
import type { Database } from '../db/client.js';

const VALID_PERMISSIONS = new Set<string>(ALL_PERMISSIONS);

export interface InsertRoleInput {
	slug: string;
	name: string;
	description: string;
	permissions: Permission[];
	pageRules: PageAccessRule[];
	isSystem: boolean;
	now: string;
	/** Workspace slug for custom roles; defaults to the default workspace. */
	workspaceSlug?: string;
}

export interface UpdateRoleRecordInput {
	id: string;
	name: string;
	description: string;
	permissions: Permission[];
	pageRules: PageAccessRule[];
	now: string;
	workspaceSlug?: string;
}

function parsePermissions(raw: unknown): Permission[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter(
		(item): item is Permission => typeof item === 'string' && VALID_PERMISSIONS.has(item)
	);
}

function parsePageRules(raw: unknown): PageAccessRule[] {
	if (!Array.isArray(raw)) return [];
	const rules: PageAccessRule[] = [];
	for (const candidate of raw) {
		const result = pageAccessRuleSchema.safeParse(candidate);
		if (result.success) rules.push(result.data);
	}
	return rules;
}

export function mapRoleRowToRbacRole(row: RoleRow): RbacRole {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		description: row.description ?? '',
		permissions: parsePermissions(row.permissions),
		pageRules: parsePageRules(row.pageRules),
		isSystem: row.isSystem,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	};
}

function toDate(value: string | Date): Date {
	const parsed = value instanceof Date ? value : new Date(value);
	return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

async function resolveWorkspaceId(db: Database, workspaceSlug: string): Promise<string | null> {
	const [row] = await db
		.select({ id: workspaces.id })
		.from(workspaces)
		.where(eq(workspaces.slug, workspaceSlug))
		.limit(1);
	return row?.id ?? null;
}

function roleScope(workspaceId: string | null): SQL | undefined {
	return workspaceId
		? or(isNull(roles.workspaceId), eq(roles.workspaceId, workspaceId))
		: isNull(roles.workspaceId);
}

/**
 * Lists global/system roles plus custom roles scoped to the requested workspace.
 * A custom role created in workspace A is never returned for workspace B.
 */
export async function listAllRoles(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<RbacRole[]> {
	const db = await getDb();
	const workspaceId = await resolveWorkspaceId(db, workspaceSlug);
	const rows = await db
		.select()
		.from(roles)
		.where(roleScope(workspaceId))
		.orderBy(desc(roles.isSystem), asc(roles.createdAt));
	return rows.map(mapRoleRowToRbacRole);
}

export async function findRoleBySlug(
	slug: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<RbacRole | null> {
	const db = await getDb();
	const workspaceId = await resolveWorkspaceId(db, workspaceSlug);
	const [row] = await db
		.select()
		.from(roles)
		.where(and(eq(roles.slug, slug), roleScope(workspaceId)))
		.limit(1);
	return row ? mapRoleRowToRbacRole(row) : null;
}

export async function insertRole(input: InsertRoleInput): Promise<RbacRole> {
	const db = await getDb();
	const requestedSlug = input.workspaceSlug ?? DEFAULT_WORKSPACE_SLUG;
	const resolvedWorkspaceId = input.isSystem
		? null
		: await resolveWorkspaceId(db, requestedSlug);

	if (!input.isSystem && !resolvedWorkspaceId) {
		throw new Error(`Workspace "${requestedSlug}" not found`);
	}

	const now = toDate(input.now);
	const [created] = await db
		.insert(roles)
		.values({
			workspaceId: resolvedWorkspaceId,
			slug: input.slug,
			name: input.name,
			description: input.description,
			permissions: [...new Set(input.permissions)],
			pageRules: input.pageRules,
			isSystem: input.isSystem,
			createdAt: now,
			updatedAt: now
		})
		.returning();

	if (!created) throw new Error('Failed to create role');
	return mapRoleRowToRbacRole(created);
}

export async function updateRoleRecord(input: UpdateRoleRecordInput): Promise<RbacRole> {
	if (!isValidUuid(input.id)) {
		throw new Error('Role not found');
	}

	const db = await getDb();
	const requestedSlug = input.workspaceSlug ?? DEFAULT_WORKSPACE_SLUG;
	const workspaceId = await resolveWorkspaceId(db, requestedSlug);
	const [updated] = await db
		.update(roles)
		.set({
			name: input.name,
			description: input.description,
			permissions: [...new Set(input.permissions)],
			pageRules: input.pageRules,
			updatedAt: toDate(input.now)
		})
		.where(and(eq(roles.id, input.id), roleScope(workspaceId)))
		.returning();

	if (!updated) throw new Error('Role not found');
	return mapRoleRowToRbacRole(updated);
}

export async function deleteRoleById(
	roleRecordId: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	if (!isValidUuid(roleRecordId)) return;
	const db = await getDb();
	const workspaceId = await resolveWorkspaceId(db, workspaceSlug);
	await db
		.delete(roles)
		.where(
			and(
				eq(roles.id, roleRecordId),
				eq(roles.isSystem, false),
				roleScope(workspaceId)
			)
		);
}
