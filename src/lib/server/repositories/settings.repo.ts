import { and, eq } from 'drizzle-orm';
import type { WorkspaceSettings } from '../../domain/settings/settings.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { withTx, type Database } from '../db/client.js';
import { getDb } from '../db/bootstrap.js';
import { settings, workspaces, WORKSPACE_SETTINGS_KEY } from '../db/schema.js';
import { findWorkspaceBySlug } from './workspace.repo.js';

export interface WorkspaceSettingsValue {
	siteTitle: string;
	siteDescription: string;
	homePath: string;
	showDraftsInSidebar: boolean;
	requireApprovalForEdits: boolean;
}

function asNonEmptyString(value: unknown): string | null {
	return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function asBoolean(value: unknown): boolean | null {
	return typeof value === 'boolean' ? value : null;
}

function parseStoredValue(raw: unknown): Partial<WorkspaceSettingsValue> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
	const record = raw as Record<string, unknown>;
	const parsed: Partial<WorkspaceSettingsValue> = {};
	const siteTitle = asNonEmptyString(record.siteTitle);
	if (siteTitle !== null) parsed.siteTitle = siteTitle;
	if (typeof record.siteDescription === 'string') parsed.siteDescription = record.siteDescription;
	const homePath = asNonEmptyString(record.homePath);
	if (homePath !== null) parsed.homePath = homePath;
	const showDrafts = asBoolean(record.showDraftsInSidebar);
	if (showDrafts !== null) parsed.showDraftsInSidebar = showDrafts;
	const requireApproval = asBoolean(record.requireApprovalForEdits);
	if (requireApproval !== null) parsed.requireApprovalForEdits = requireApproval;
	return parsed;
}

async function selectSettingsBySlug(db: Database, workspaceSlug: string) {
	const [row] = await db
		.select({
			workspace: workspaces,
			setting: settings
		})
		.from(workspaces)
		.leftJoin(
			settings,
			and(
				eq(settings.workspaceId, workspaces.id),
				eq(settings.key, WORKSPACE_SETTINGS_KEY)
			)
		)
		.where(eq(workspaces.slug, workspaceSlug))
		.limit(1);
	return row ?? null;
}

export async function readWorkspaceSettings(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceSettings> {
	const db = await getDb();
	let row = await selectSettingsBySlug(db, workspaceSlug);
	if (!row && workspaceSlug !== DEFAULT_WORKSPACE_SLUG) {
		row = await selectSettingsBySlug(db, DEFAULT_WORKSPACE_SLUG);
	}

	if (!row) {
		return {
			siteTitle: 'Wiki KB',
			siteDescription: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			requireApprovalForEdits: false,
			updatedAt: new Date().toISOString()
		};
	}

	const { workspace, setting } = row;
	const stored = parseStoredValue(setting?.value);

	return {
		siteTitle: stored.siteTitle ?? workspace.name ?? 'Wiki KB',
		siteDescription: stored.siteDescription ?? workspace.description ?? '',
		homePath: stored.homePath ?? workspace.homePath ?? 'home',
		showDraftsInSidebar: stored.showDraftsInSidebar ?? workspace.showDraftsInSidebar ?? true,
		requireApprovalForEdits:
			stored.requireApprovalForEdits ?? workspace.requireApprovalForEdits ?? false,
		updatedAt: (setting?.updatedAt ?? workspace.updatedAt).toISOString()
	};
}

export async function writeWorkspaceSettings(
	input: {
		siteTitle: string;
		siteDescription: string;
		homePath: string;
		showDraftsInSidebar: boolean;
		requireApprovalForEdits: boolean;
	},
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<WorkspaceSettings> {
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) {
		throw new Error(`Workspace "${workspaceSlug}" not found`);
	}

	const now = new Date();
	const value: WorkspaceSettingsValue = {
		siteTitle: input.siteTitle,
		siteDescription: input.siteDescription,
		homePath: input.homePath,
		showDraftsInSidebar: input.showDraftsInSidebar,
		requireApprovalForEdits: input.requireApprovalForEdits
	};

	await withTx(async (tx) => {
		const [updated] = await tx
			.update(workspaces)
			.set({
				name: input.siteTitle,
				description: input.siteDescription,
				homePath: input.homePath,
				showDraftsInSidebar: input.showDraftsInSidebar,
				requireApprovalForEdits: input.requireApprovalForEdits,
				updatedAt: now
			})
			.where(and(eq(workspaces.id, workspace.id), eq(workspaces.slug, workspaceSlug)))
			.returning({ id: workspaces.id });

		if (!updated) {
			throw new Error(`Workspace "${workspaceSlug}" not found`);
		}

		await tx
			.insert(settings)
			.values({
				workspaceId: workspace.id,
				key: WORKSPACE_SETTINGS_KEY,
				value: { ...value },
				createdAt: now,
				updatedAt: now
			})
			.onConflictDoUpdate({
				target: [settings.workspaceId, settings.key],
				set: {
					value: { ...value },
					updatedAt: now
				}
			});
	});

	return {
		...value,
		updatedAt: now.toISOString()
	};
}

/** Generic workspace-scoped JSON setting read (SQL stays in repository layer). */
export async function readWorkspaceSettingValue(
	workspaceSlug: string,
	key: string
): Promise<unknown> {
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) return null;
	const db = await getDb();
	const [row] = await db
		.select({ value: settings.value })
		.from(settings)
		.where(and(eq(settings.workspaceId, workspace.id), eq(settings.key, key)))
		.limit(1);
	return row?.value ?? null;
}

/** Generic workspace-scoped JSON setting upsert (SQL stays in repository layer). */
export async function writeWorkspaceSettingValue(
	workspaceSlug: string,
	key: string,
	value: Record<string, unknown>
): Promise<void> {
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) throw new Error(`Workspace "${workspaceSlug}" not found`);
	const now = new Date();
	await withTx(async (tx) => {
		const [updated] = await tx
			.update(workspaces)
			.set({ updatedAt: now })
			.where(and(eq(workspaces.id, workspace.id), eq(workspaces.slug, workspace.slug)))
			.returning({ id: workspaces.id });
		if (!updated) throw new Error(`Workspace "${workspaceSlug}" not found`);
		await tx
			.insert(settings)
			.values({
				workspaceId: workspace.id,
				key,
				value,
				createdAt: now,
				updatedAt: now
			})
			.onConflictDoUpdate({
				target: [settings.workspaceId, settings.key],
				set: { value, updatedAt: now }
			});
	});
}
