import {
	normalizeStoredDocsManifest,
	requireDocsManifest,
	type DocsManifest
} from '../../domain/docs/docs-manifest.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	findWorkspaceBySlug,
	updateWorkspaceDocsManifest
} from '../repositories/workspace.repo.js';

/** Read and safely normalize the stored docs.json manifest for a workspace. */
export async function getWorkspaceDocsManifest(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<DocsManifest> {
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) throw new Error(`Workspace "${workspaceSlug}" not found`);
	return normalizeStoredDocsManifest(workspace.docsManifest);
}

/** Public docs shell read; returns null for unknown workspaces without leaking internals. */
export async function getPublicWorkspaceDocsManifest(
	workspaceSlug: string
): Promise<DocsManifest | null> {
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) return null;
	return normalizeStoredDocsManifest(workspace.docsManifest);
}

/** Validate and persist an imported docs.json manifest. Invalid input is rejected. */
export async function importWorkspaceDocsManifest(
	workspaceSlug: string,
	rawManifest: unknown
): Promise<DocsManifest> {
	const parsed = requireDocsManifest(rawManifest);
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) throw new Error(`Workspace "${workspaceSlug}" not found`);
	const saved = await updateWorkspaceDocsManifest(
		workspace.slug,
		parsed as Record<string, unknown>
	);
	if (!saved) throw new Error(`Workspace "${workspaceSlug}" not found`);
	return parsed;
}

/** Export the stored docs.json manifest as JSON-serializable data. */
export async function exportWorkspaceDocsManifest(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<DocsManifest> {
	return getWorkspaceDocsManifest(workspaceSlug);
}
