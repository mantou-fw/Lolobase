import { command, query } from '$app/server';
import { deleteAssetSchema } from '#lib/domain/asset/asset.schema.js';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { listAllAssets, removeAsset } from '#lib/server/services/asset.service.js';

export const fetchAssets = query(async () => {
	await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return listAllAssets(workspace);
});

export const deleteAssetCommand = command(deleteAssetSchema, async ({ id }) => {
	await assertPermission('assets:write');
	const workspace = await resolveActiveWorkspaceSlug();
	const result = await removeAsset(id, workspace);
	await fetchAssets().refresh();
	return result;
});
