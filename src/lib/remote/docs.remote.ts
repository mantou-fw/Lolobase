import { command, query } from '$app/server';
import { z } from 'zod';
import { docsSnippetInputSchema } from '#lib/domain/docs/docs-snippet.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import {
	exportWorkspaceDocsManifest,
	importWorkspaceDocsManifest
} from '#lib/server/services/docs-manifest.service.js';
import {
	deleteWorkspaceDocsSnippet,
	listWorkspaceDocsSnippets,
	saveWorkspaceDocsSnippet
} from '#lib/server/services/docs-snippet.service.js';

export const fetchDocsManifest = query(async () => {
	await assertPermission('workspaces:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	return exportWorkspaceDocsManifest(workspace);
});

export const exportDocsManifest = query(async () => {
	await assertPermission('workspaces:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	return exportWorkspaceDocsManifest(workspace);
});

export const importDocsManifestCommand = command(
	z.object({ manifest: z.record(z.string(), z.unknown()) }),
	async ({ manifest }) => {
		await assertPermission('workspaces:manage');
		const workspace = await resolveActiveWorkspaceSlug();
		const saved = await importWorkspaceDocsManifest(workspace, manifest);
		await fetchDocsManifest().refresh();
		return saved;
	}
);

export const fetchDocsSnippets = query(async () => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listWorkspaceDocsSnippets(workspace);
});

export const saveDocsSnippetCommand = command(docsSnippetInputSchema, async (input) => {
	await assertPermission('pages:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const saved = await saveWorkspaceDocsSnippet(input, workspace);
	await fetchDocsSnippets().refresh();
	return saved;
});

export const deleteDocsSnippetCommand = command(
	z.object({ name: z.string().trim().min(1).max(80) }),
	async ({ name }) => {
		await assertPermission('pages:write');
		const workspace = await resolveActiveWorkspaceSlug();
		const result = await deleteWorkspaceDocsSnippet(name, workspace);
		await fetchDocsSnippets().refresh();
		return result;
	}
);
