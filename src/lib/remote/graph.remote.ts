import { query } from '$app/server';
import { assertPermission } from '#lib/server/security/auth-guard.js';
import { resolveActiveWorkspaceSlug } from '#lib/server/security/workspace-context.js';
import { buildKnowledgeGraph } from '#lib/server/services/graph.service.js';

export const fetchKnowledgeGraph = query(async () => {
	const actor = await assertPermission('pages:read');
	const workspace = await resolveActiveWorkspaceSlug();
	return buildKnowledgeGraph(workspace, actor.rbacRole);
});
