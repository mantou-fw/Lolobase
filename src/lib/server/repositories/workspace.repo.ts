import { asc, desc, eq } from 'drizzle-orm';
import type { WorkspaceSummary } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { withTx } from '../db/client.js';
import { getTenantContext } from '../db/tenant-context.js';
import { isValidUuid } from '../db/record-id.js';
import { workspaceMembers, workspaces, type WorkspaceRow } from '../db/schema.js';
import { ensureDefaultOrganization } from './organization.repo.js';

export interface InsertWorkspaceInput {
	organizationId?: string;
	slug: string;
	name: string;
	description: string;
	icon: string;
	homePath: string;
	showDraftsInSidebar: boolean;
	isDefault: boolean;
	now: string;
	sourceOfTruth?: 'database' | 'git';
}

export interface UpdateWorkspaceRecordInput {
	id: string;
	name: string;
	description: string;
	icon: string;
	homePath: string;
	showDraftsInSidebar: boolean;
	requireApprovalForEdits?: boolean;
	sourceOfTruth?: 'database' | 'git';
	now: string;
}

function toDate(value: string | Date): Date {
	const parsed = value instanceof Date ? value : new Date(value);
	return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function mapRowToWorkspace(row: WorkspaceRow): WorkspaceSummary {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		description: row.description ?? '',
		icon: row.icon || '📚',
		homePath: row.homePath || 'home',
		showDraftsInSidebar: row.showDraftsInSidebar,
		requireApprovalForEdits: row.requireApprovalForEdits,
		isDefault: row.isDefault,
		sourceOfTruth: row.sourceOfTruth ?? 'database',
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString()
	};
}

/**
 * Workspaces are the tenant roots, so there is no parent workspace_id column;
 * every lookup targets the globally unique workspace slug or UUID primary key.
 */
export async function listAllWorkspaces(): Promise<WorkspaceSummary[]> {
	const db = await getDb();
	const rows = await db
		.select()
		.from(workspaces)
		.orderBy(desc(workspaces.isDefault), asc(workspaces.createdAt));
	return rows.map(mapRowToWorkspace);
}

export async function listWorkspacesByUser(userId: string): Promise<WorkspaceSummary[]> {
	if (!isValidUuid(userId)) return [];
	const db = await getDb();
	const rows = await db
		.select({ workspace: workspaces })
		.from(workspaceMembers)
		.innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
		.where(eq(workspaceMembers.userId, userId))
		.orderBy(desc(workspaces.isDefault), asc(workspaces.createdAt));
	return rows.map((row) => mapRowToWorkspace(row.workspace));
}

export interface PublicWorkspaceCacheInfo {
	id: string;
	organizationId: string;
	slug: string;
	name: string;
	description: string;
	icon: string;
	homePath: string;
	showDraftsInSidebar: boolean;
	contentRevision: number;
	docsManifest: unknown;
	isDefault: boolean;
	createdAt: Date;
	updatedAt: Date;
}

/** Single-query workspace metadata + revision check for public docs caching. */
export async function findPublicWorkspaceCacheInfo(
	slug: string
): Promise<PublicWorkspaceCacheInfo | null> {
	const db = await getDb();
	const [row] = await db
		.select({
			id: workspaces.id,
			organizationId: workspaces.organizationId,
			slug: workspaces.slug,
			name: workspaces.name,
			description: workspaces.description,
			icon: workspaces.icon,
			homePath: workspaces.homePath,
			showDraftsInSidebar: workspaces.showDraftsInSidebar,
			contentRevision: workspaces.contentRevision,
			docsManifest: workspaces.docsManifest,
			isDefault: workspaces.isDefault,
			createdAt: workspaces.createdAt,
			updatedAt: workspaces.updatedAt
		})
		.from(workspaces)
		.where(eq(workspaces.slug, slug))
		.limit(1);
	if (!row) return null;
	return { ...row, contentRevision: Number(row.contentRevision) || 1 };
}

export async function findWorkspaceBySlug(slug: string): Promise<WorkspaceSummary | null> {
	const run = async () => {
		const db = await getDb();
		const [row] = await db
			.select()
			.from(workspaces)
			.where(eq(workspaces.slug, slug))
			.limit(1);
		return row ? mapRowToWorkspace(row) : null;
	};
	// Honor an explicit TenantContext even when callers did not start withTx.
	return getTenantContext()?.orgId ? withTx(run) : run();
}

export interface WorkspaceTenantScope {
	workspaceId: string;
	organizationId: string;
	slug: string;
}

/** Minimal tenant identity for background-job payloads (UUID + owning org). */
export async function findWorkspaceTenantScopeBySlug(
	slug: string
): Promise<WorkspaceTenantScope | null> {
	const db = await getDb();
	const [row] = await db
		.select({
			workspaceId: workspaces.id,
			organizationId: workspaces.organizationId,
			slug: workspaces.slug
		})
		.from(workspaces)
		.where(eq(workspaces.slug, slug))
		.limit(1);
	return row ?? null;
}

/** Minimal tenant identity resolved from an internal workspace UUID. */
export async function findWorkspaceTenantScopeById(
	id: string
): Promise<WorkspaceTenantScope | null> {
	if (!isValidUuid(id)) return null;
	const db = await getDb();
	const [row] = await db
		.select({
			workspaceId: workspaces.id,
			organizationId: workspaces.organizationId,
			slug: workspaces.slug
		})
		.from(workspaces)
		.where(eq(workspaces.id, id))
		.limit(1);
	return row ?? null;
}

export async function insertWorkspace(input: InsertWorkspaceInput): Promise<WorkspaceSummary> {
	const db = await getDb();
	const now = toDate(input.now);
	const organizationId =
		input.organizationId ?? (await ensureDefaultOrganization(db));
	const [created] = await db
		.insert(workspaces)
		.values({
			organizationId,
			slug: input.slug,
			name: input.name,
			description: input.description,
			icon: input.icon,
			homePath: input.homePath,
			showDraftsInSidebar: input.showDraftsInSidebar,
			isDefault: input.isDefault,
			sourceOfTruth: input.sourceOfTruth ?? 'database',
			createdAt: now,
			updatedAt: now
		})
		.returning();

	if (!created) throw new Error('Failed to create workspace');
	return mapRowToWorkspace(created);
}

export async function updateWorkspaceRecord(
	input: UpdateWorkspaceRecordInput
): Promise<WorkspaceSummary> {
	if (!isValidUuid(input.id)) {
		throw new Error('Workspace not found');
	}

	const db = await getDb();
	const [updated] = await db
		.update(workspaces)
		.set({
			name: input.name,
			description: input.description,
			icon: input.icon,
			homePath: input.homePath,
			showDraftsInSidebar: input.showDraftsInSidebar,
			requireApprovalForEdits: input.requireApprovalForEdits ?? false,
			...(input.sourceOfTruth !== undefined ? { sourceOfTruth: input.sourceOfTruth } : {}),
			updatedAt: toDate(input.now)
		})
		.where(eq(workspaces.id, input.id))
		.returning();

	if (!updated) throw new Error('Workspace not found');
	return mapRowToWorkspace(updated);
}

/** Internal docs manifest read; never expose it through WorkspaceSummary. */
export async function findWorkspaceDocsManifestBySlug(
	slug: string
): Promise<{ docsManifest: unknown } | null> {
	const db = await getDb();
	const [row] = await db
		.select({ docsManifest: workspaces.docsManifest })
		.from(workspaces)
		.where(eq(workspaces.slug, slug))
		.limit(1);
	if (!row) return null;
	// Preserve non-object JSONB values (null/array/string/number/bool) so
	// callers can fail closed instead of silently treating them as {}.
	return { docsManifest: row.docsManifest };
}

export async function updateWorkspaceDocsManifest(
	slug: string,
	manifest: Record<string, unknown>,
	now: string = new Date().toISOString()
): Promise<Record<string, unknown> | null> {
	const db = await getDb();
	const [updated] = await db
		.update(workspaces)
		.set({ docsManifest: manifest, updatedAt: toDate(now) })
		.where(eq(workspaces.slug, slug))
		.returning({ docsManifest: workspaces.docsManifest });
	if (!updated) return null;
	if (
		!updated.docsManifest ||
		typeof updated.docsManifest !== 'object' ||
		Array.isArray(updated.docsManifest)
	) {
		throw new Error('Stored docs manifest is not a JSON object');
	}
	return updated.docsManifest as Record<string, unknown>;
}

export async function deleteWorkspaceById(workspaceRecordId: string): Promise<void> {
	if (!isValidUuid(workspaceRecordId)) return;
	const db = await getDb();
	await db.delete(workspaces).where(eq(workspaces.id, workspaceRecordId));
}
