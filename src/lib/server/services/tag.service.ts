import type { PageSummary } from '../../domain/page/page.types.js';
import type { TagSummary } from '../../domain/tag/tag.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { listPageSummaries } from './page.service.js';
import { replacePageTags } from '../repositories/page.repo.js';

export async function listTagsWithCounts(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole
): Promise<TagSummary[]> {
	const pages = await listPageSummaries(workspaceId, role);
	const counts = new Map<string, number>();

	for (const page of pages) {
		for (const tag of page.tags) {
			counts.set(tag, (counts.get(tag) ?? 0) + 1);
		}
	}

	return [...counts.entries()]
		.map(([tag, count]) => ({ tag, count }))
		.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export async function listPagesByTags(
	selectedTags: string[],
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole
): Promise<PageSummary[]> {
	const pages = await listPageSummaries(workspaceId, role);
	if (selectedTags.length === 0) return pages;

	const required = selectedTags.map((tag) => tag.toLowerCase());
	return pages
		.filter((page) => {
			const pageSet = new Set(page.tags.map((tag) => tag.toLowerCase()));
			return required.every((tag) => pageSet.has(tag));
		});
}

export async function renameTagAcrossPages(
	fromTag: string,
	toTag: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole
): Promise<{ updatedPages: number }> {
	if (fromTag === toTag) return { updatedPages: 0 };
	const pages = await listPageSummaries(workspaceId, role);
	let updatedPages = 0;

	for (const page of pages) {
		if (role && !canAccessPage(role, 'pages:manage', page.path)) continue;
		if (!page.tags.includes(fromTag)) continue;
		const nextTags = [...new Set(page.tags.map((tag) => (tag === fromTag ? toTag : tag)))];
		await replacePageTags(page.id, nextTags);
		updatedPages += 1;
	}

	return { updatedPages };
}

export async function deleteTagAcrossPages(
	tagToRemove: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole
): Promise<{ updatedPages: number }> {
	const pages = await listPageSummaries(workspaceId, role);
	let updatedPages = 0;

	for (const page of pages) {
		if (role && !canAccessPage(role, 'pages:manage', page.path)) continue;
		if (!page.tags.includes(tagToRemove)) continue;
		const nextTags = page.tags.filter((tag) => tag !== tagToRemove);
		await replacePageTags(page.id, nextTags);
		updatedPages += 1;
	}

	return { updatedPages };
}
