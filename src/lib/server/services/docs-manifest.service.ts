import {
	normalizeStoredDocsManifest,
	requireDocsManifest,
	type DocsManifest
} from '../../domain/docs/docs-manifest.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	findWorkspaceBySlug,
	findWorkspaceDocsManifestBySlug,
	updateWorkspaceDocsManifest
} from '../repositories/workspace.repo.js';
import { validateManifestOpenApiContent } from './docs-validation.service.js';

/** Read and safely normalize the stored docs.json manifest for a workspace. */
export async function getWorkspaceDocsManifest(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<DocsManifest> {
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) throw new Error(`Workspace "${workspaceSlug}" not found`);
	const row = await findWorkspaceDocsManifestBySlug(workspaceSlug);
	if (!row) throw new Error(`Workspace "${workspaceSlug}" not found`);
	const manifest = normalizeStoredDocsManifest(row.docsManifest);
	if (!manifest) throw new Error(`Workspace "${workspaceSlug}" has an invalid docs manifest`);
	return manifest;
}

/** Internal/public read used where invalid stored manifests must fail closed (null). */
export async function getPublicWorkspaceDocsManifest(
	workspaceSlug: string
): Promise<DocsManifest | null> {
	const workspace = await findWorkspaceBySlug(workspaceSlug);
	if (!workspace) return null;
	const row = await findWorkspaceDocsManifestBySlug(workspaceSlug);
	if (!row) return null;
	return normalizeStoredDocsManifest(row.docsManifest);
}

/** Validate and persist an imported docs.json manifest. Invalid input is rejected. */
export async function importWorkspaceDocsManifest(
	workspaceSlug: string,
	rawManifest: unknown
): Promise<DocsManifest> {
	const parsed = requireDocsManifest(rawManifest);
	const openApiIssues = validateManifestOpenApiContent(parsed);
	if (openApiIssues.length > 0) {
		throw new Error(`Invalid OpenAPI content in docs.json manifest: ${openApiIssues.join('; ')}`);
	}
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
