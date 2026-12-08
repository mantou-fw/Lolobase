import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	createSingleLink,
	deleteLinksForPage,
	replaceOutboundLinks
} from '../repositories/link.repo.js';
import { findAllPages, findPagesByPaths } from '../repositories/page.repo.js';

export async function syncOutboundLinksForPage(
	pageId: string,
	outboundTargets: string[],
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	const matchedTargets = await findPagesByPaths(outboundTargets, workspaceId);
	const targetIds = matchedTargets.map((page) => page.id);
	await replaceOutboundLinks(pageId, targetIds);
}

export async function reconnectInboundLinksToPath(
	targetPageId: string,
	targetPath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	const allPages = await findAllPages(workspaceId);
	for (const candidate of allPages) {
		if (candidate.id === targetPageId) continue;
		if (!candidate.outboundTargets.includes(targetPath)) continue;
		await createSingleLink(candidate.id, targetPageId);
	}
}

export async function removeAllLinksForPage(pageId: string): Promise<void> {
	await deleteLinksForPage(pageId);
}
