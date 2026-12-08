import type { SearchPagesInput } from '../../domain/page/page.schema.js';
import type { SearchResult } from '../../domain/page/page.types.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import {
	extractContextSnippet,
	scoreHybridSearchDocument
} from '../../domain/search/fuzzy-search.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	findAllPages,
	searchPagesFullTextBm25,
	type PageRow
} from '../repositories/page.repo.js';

function matchesTagFilter(page: PageRow, requiredTags: string[]): boolean {
	if (requiredTags.length === 0) return true;
	const pageTagSet = new Set(page.tags.map((tag) => tag.toLowerCase()));
	return requiredTags.every((tag) => pageTagSet.has(tag.toLowerCase()));
}

export async function searchPages(
	input: SearchPagesInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null
): Promise<SearchResult[]> {
	const [pages, bm25Scores] = await Promise.all([
		findAllPages(workspaceId),
		searchPagesFullTextBm25(input.query, workspaceId)
	]);

	const results: SearchResult[] = [];

	for (const page of pages) {
		if (role && !canAccessPage(role, 'pages:read', page.path)) continue;
		if (input.publishState !== 'all' && page.publishState !== input.publishState) continue;
		if (!matchesTagFilter(page, input.tags)) continue;

		const bm25Score = bm25Scores.get(page.id) ?? 0;
		const scored = scoreHybridSearchDocument(page, input.query, bm25Score);
		if (scored.score <= 0) continue;

		results.push({
			id: page.id,
			path: page.path,
			title: page.title,
			description: page.description,
			tags: page.tags,
			publishState: page.publishState,
			snippet: extractContextSnippet(page.content, page.description, scored.matchedTerms),
			score: scored.score,
			matchType: scored.matchType,
			matchedTerms: scored.matchedTerms,
			updatedAt: page.updatedAt
		});
	}

	return results
		.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
		.slice(0, input.limit);
}
