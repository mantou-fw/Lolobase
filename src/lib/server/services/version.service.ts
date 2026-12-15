import { computeLineDiff, summarizeDiff } from '../../domain/page/page-diff.js';
import { extractInternalLinks } from '../../domain/page/page-links.js';
import type { PageDiffLine, PageDiffSummary, PageVersion } from '../../domain/page/page.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { findPageById, findPageByPath, updatePageRecord } from '../repositories/page.repo.js';
import {
	findVersionById,
	getNextVersionNumber,
	insertPageVersion,
	listVersionsByPageId
} from '../repositories/version.repo.js';
import { syncOutboundLinksForPage } from './link.service.js';

export interface VersionHistoryBundle {
	pageId: string;
	pagePath: string;
	pageTitle: string;
	isLocked: boolean;
	versions: PageVersion[];
}

export interface VersionComparison {
	fromVersion: PageVersion;
	toVersion: PageVersion;
	lines: PageDiffLine[];
	summary: PageDiffSummary;
}

export async function getPageVersionHistory(
	pagePath: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<VersionHistoryBundle | null> {
	const page = await findPageByPath(pagePath, workspaceId);
	if (!page) return null;
	const versions = await listVersionsByPageId(page.id);
	return {
		pageId: page.id,
		pagePath: page.path,
		pageTitle: page.title,
		isLocked: page.isLocked,
		versions
	};
}

export async function comparePageVersions(
	fromVersionId: string,
	toVersionId: string,
	workspaceId: string,
	role: RbacRole
): Promise<VersionComparison> {
	const [fromVersion, toVersion] = await Promise.all([
		findVersionById(fromVersionId),
		findVersionById(toVersionId)
	]);
	const page = fromVersion && await findPageById(fromVersion.pageId);
	if (!fromVersion || !toVersion || fromVersion.pageId !== toVersion.pageId ||
		!page || page.workspaceId !== workspaceId || !canAccessPage(role, 'pages:read', page.path)) {
		throw new Error('One or both requested versions could not be found');
	}
	const lines = computeLineDiff(fromVersion.content, toVersion.content);
	const summary = summarizeDiff(lines);
	return { fromVersion, toVersion, lines, summary };
}

export async function restorePageVersion(
	pagePath: string,
	versionId: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ path: string; restoredVersionNumber: number; newVersionNumber: number }> {
	const [page, targetVersion] = await Promise.all([
		findPageByPath(pagePath, workspaceId),
		findVersionById(versionId)
	]);

	if (!page) throw new Error(`Page not found at "${pagePath}"`);
	if (page.isLocked) throw new Error('Unlock the page before restoring a version');
	if (!targetVersion || targetVersion.pageId !== page.id) {
		throw new Error('Version does not belong to this page');
	}

	const now = new Date().toISOString();
	const outboundTargets = extractInternalLinks(targetVersion.content);

	await updatePageRecord({
		id: page.id,
		path: page.path,
		title: targetVersion.title,
		description: targetVersion.description,
		icon: page.icon,
		content: targetVersion.content,
		tags: targetVersion.tags,
		publishState: page.publishState,
		outboundTargets,
		now
	});

	const nextVersionNumber = await getNextVersionNumber(page.id);
	await insertPageVersion({
		workspaceId,
		pageId: page.id,
		versionNumber: nextVersionNumber,
		action: 'restored',
		path: page.path,
		title: targetVersion.title,
		description: targetVersion.description,
		content: targetVersion.content,
		tags: targetVersion.tags,
		reason: `Restored from v${targetVersion.versionNumber}`,
		createdAt: now
	});

	await syncOutboundLinksForPage(page.id, outboundTargets, workspaceId);

	return {
		path: page.path,
		restoredVersionNumber: targetVersion.versionNumber,
		newVersionNumber: nextVersionNumber
	};
}
