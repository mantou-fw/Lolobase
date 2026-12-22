import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	deleteLinksForPage,
	reconnectInboundLinksToPage,
	replaceOutboundLinksForPage
} from '../repositories/link.repo.js';
import { findPageById } from '../repositories/page.repo.js';

export async function syncOutboundLinksForPage(
	pageId: string,
	outboundTargets: string[],
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	const page = await findPageById(pageId, workspaceId);
	if (!page) throw new Error('Page not found');
	await replaceOutboundLinksForPage({
		workspaceId,
		sourcePageId: page.id,
		sourceSlug: page.path,
		targetPaths: outboundTargets
	});
}

export async function reconnectInboundLinksToPath(
	targetPageId: string,
	targetPath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	await reconnectInboundLinksToPage(targetPageId, targetPath, workspaceId);
}

export async function removeAllLinksForPage(
	pageId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<void> {
	await deleteLinksForPage(pageId, workspaceId);
}
