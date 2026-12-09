import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { createWorkspaceBackup } from '#lib/server/services/backup.service.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	await assertPermission('workspaces:manage');
	const workspace = await resolveActiveWorkspaceSlug();
	const backup = await createWorkspaceBackup(workspace);
	const dateStamp = new Date().toISOString().slice(0, 10);

	return new Response(JSON.stringify(backup, null, 2), {
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Content-Disposition': `attachment; filename="lolobase-${workspace}-backup-${dateStamp}.json"`,
			'Cache-Control': 'no-store'
		}
	});
};
