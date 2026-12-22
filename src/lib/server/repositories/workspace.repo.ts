import type { WorkspaceSummary } from '../../domain/workspace/workspace.types.js';
import { getDb } from '../db/surreal/bootstrap.js';
import { runQuery } from '../db/surreal/client.js';
import { toIdString, toIsoString, toRecordId } from '../db/surreal/record-id.js';

interface RawWorkspaceRecord {
	id: unknown;
	slug: string;
	name: string;
	description?: string;
	icon?: string;
	home_path?: string;
	show_drafts_in_sidebar?: boolean;
	require_approval_for_edits?: boolean;
	is_default?: boolean;
	created_at?: unknown;
	updated_at?: unknown;
}

export interface InsertWorkspaceInput {
	slug: string;
	name: string;
	description: string;
	icon: string;
	homePath: string;
	showDraftsInSidebar: boolean;
	isDefault: boolean;
	now: string;
}

export interface UpdateWorkspaceRecordInput {
	id: string;
	name: string;
	description: string;
	icon: string;
	homePath: string;
	showDraftsInSidebar: boolean;
	requireApprovalForEdits?: boolean;
	now: string;
}

function mapRawToWorkspace(raw: RawWorkspaceRecord): WorkspaceSummary {
	return {
		id: toIdString(raw.id),
		slug: raw.slug,
		name: raw.name,
		description: raw.description ?? '',
		icon: raw.icon || '📚',
		homePath: raw.home_path || 'home',
		showDraftsInSidebar: raw.show_drafts_in_sidebar ?? true,
		requireApprovalForEdits: Boolean(raw.require_approval_for_edits),
		isDefault: Boolean(raw.is_default),
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
}

export async function listAllWorkspaces(): Promise<WorkspaceSummary[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawWorkspaceRecord[]]>(
		db,
		'SELECT * FROM workspace ORDER BY is_default DESC, created_at ASC;'
	);
	return (rows ?? []).map(mapRawToWorkspace);
}

export async function findWorkspaceBySlug(slug: string): Promise<WorkspaceSummary | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawWorkspaceRecord[]]>(
		db,
		'SELECT * FROM workspace WHERE slug = $slug LIMIT 1;',
		{ slug }
	);
	const first = rows?.[0];
	return first ? mapRawToWorkspace(first) : null;
}

export async function insertWorkspace(input: InsertWorkspaceInput): Promise<WorkspaceSummary> {
	const db = await getDb();
	const [rows] = await runQuery<[RawWorkspaceRecord[]]>(
		db,
		`CREATE workspace SET
			slug = $slug,
			name = $name,
			description = $description,
			icon = $icon,
			home_path = $homePath,
			show_drafts_in_sidebar = $showDraftsInSidebar,
			is_default = $isDefault,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{ ...input }
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create workspace');
	return mapRawToWorkspace(created);
}

export async function updateWorkspaceRecord(
	input: UpdateWorkspaceRecordInput
): Promise<WorkspaceSummary> {
	const db = await getDb();
	const [rows] = await runQuery<[RawWorkspaceRecord[]]>(
		db,
		`UPDATE $id SET
			name = $name,
			description = $description,
			icon = $icon,
			home_path = $homePath,
			show_drafts_in_sidebar = $showDraftsInSidebar,
			require_approval_for_edits = $requireApprovalForEdits,
			updated_at = $now
		RETURN AFTER;`,
		{
			id: toRecordId(input.id),
			name: input.name,
			description: input.description,
			icon: input.icon,
			homePath: input.homePath,
			showDraftsInSidebar: input.showDraftsInSidebar,
			requireApprovalForEdits: input.requireApprovalForEdits ?? false,
			now: input.now
		}
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Workspace not found');
	return mapRawToWorkspace(updated);
}

export async function deleteWorkspaceById(workspaceRecordId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: toRecordId(workspaceRecordId) });
}
