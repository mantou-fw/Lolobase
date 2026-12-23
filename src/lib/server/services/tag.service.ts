import { canRead, canViewPage, type Reader } from '../../domain/page/page-access.js';
import type { PageSummary } from '../../domain/page/page.types.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import type { TagSummary } from '../../domain/tag/tag.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { findAllPages, replacePageTags, toPageSummary } from '../repositories/page.repo.js';

export async function listTagsWithCounts(
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null,
	reader?: Reader
): Promise<TagSummary[]> {
	const pages = (await findAllPages(workspaceId)).filter((page) =>
		reader ? canRead(reader, page) : canViewPage(role, page)
	);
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
	role?: RbacRole | null,
	reader?: Reader
): Promise<PageSummary[]> {
	const pages = (await findAllPages(workspaceId)).filter((page) =>
		reader ? canRead(reader, page) : canViewPage(role, page)
	);
	if (selectedTags.length === 0) return pages.map(toPageSummary);

	const required = selectedTags.map((tag) => tag.toLowerCase());
	return pages
		.filter((page) => {
			const pageSet = new Set(page.tags.map((tag) => tag.toLowerCase()));
			return required.every((tag) => pageSet.has(tag));
		})
		.map(toPageSummary);
}

export async function renameTagAcrossPages(
	fromTag: string,
	toTag: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ updatedPages: number }> {
	if (fromTag === toTag) return { updatedPages: 0 };
	const pages = await findAllPages(workspaceId);
	let updatedPages = 0;

	for (const page of pages) {
		if (!page.tags.includes(fromTag)) continue;
		const nextTags = [...new Set(page.tags.map((tag) => (tag === fromTag ? toTag : tag)))];
		await replacePageTags(page.id, nextTags, workspaceId);
		updatedPages += 1;
	}

	return { updatedPages };
}

export async function deleteTagAcrossPages(
	tagToRemove: string,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG
): Promise<{ updatedPages: number }> {
	const pages = await findAllPages(workspaceId);
	let updatedPages = 0;

	for (const page of pages) {
		if (!page.tags.includes(tagToRemove)) continue;
		const nextTags = page.tags.filter((tag) => tag !== tagToRemove);
		await replacePageTags(page.id, nextTags, workspaceId);
		updatedPages += 1;
	}

	return { updatedPages };
}
