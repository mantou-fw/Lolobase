import { eq } from 'drizzle-orm';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/bootstrap.js';
import { getCurrentDb, type Database, type DbTransaction } from '../db/client.js';
import { workspaces } from '../db/schema.js';

export type WorkspaceExecutor = Database | DbTransaction;

/**
 * Resolves an external workspace slug to its internal UUID. All tenant-scoped
 * tables store workspace_id UUIDs, so repository writes/reads must resolve the
 * scope first and never query child tables by slug alone.
 */
export async function resolveWorkspaceIdBySlug(
	executor: WorkspaceExecutor,
	workspaceSlug: string
): Promise<string | null> {
	const [row] = await executor
		.select({ id: workspaces.id })
		.from(workspaces)
		.where(eq(workspaces.slug, workspaceSlug))
		.limit(1);
	return row?.id ?? null;
}

export async function requireWorkspaceIdBySlug(
	executor: WorkspaceExecutor,
	workspaceSlug: string
): Promise<string> {
	const workspaceId = await resolveWorkspaceIdBySlug(executor, workspaceSlug);
	if (!workspaceId) {
		throw new Error(`Workspace "${workspaceSlug}" not found`);
	}
	return workspaceId;
}

/**
 * Resolves a workspace and the executor that must be used for its queries.
 * Inside `withTx()`, both the slug lookup and the returned `db` are bound to
 * the active transaction connection so tenant-local state is preserved.
 */
export async function openWorkspaceScope(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ db: Database; workspaceId: string }> {
	// Ensure bootstrap has run outside/inside the caller's transaction, then
	// always resolve the current transaction-aware executor.
	await getDb();
	const db = getCurrentDb();
	const workspaceId = await requireWorkspaceIdBySlug(db, workspaceSlug);
	return { db, workspaceId };
}

export async function findWorkspaceScope(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ db: Database; workspaceId: string | null }> {
	await getDb();
	const db = getCurrentDb();
	const workspaceId = await resolveWorkspaceIdBySlug(db, workspaceSlug);
	return { db, workspaceId };
}
