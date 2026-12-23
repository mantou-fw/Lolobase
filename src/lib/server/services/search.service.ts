import type { SearchPagesInput } from '../../domain/page/page.schema.js';
import type { SearchResult } from '../../domain/page/page.types.js';
import { canRead, canViewPage, type Reader } from '../../domain/page/page-access.js';
import { hasPermission } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import {
	extractContextSnippet,
	scoreHybridSearchDocument
} from '../../domain/search/fuzzy-search.js';
import type {
	UnifiedSearchInput,
	UnifiedSearchResult
} from '../../domain/search/unified-search.types.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	listBoardRows,
	listTasksByWorkspace,
	searchTasksFullTextBm25
} from '../repositories/kanban.repo.js';
import { findAllNotes, searchNotesFullTextBm25 } from '../repositories/note.repo.js';
import { findAllPages, type PageRow } from '../repositories/page.repo.js';
import {
	recordSearchAnalytics,
	searchPageCandidates,
	type SearchPageCandidate
} from '../repositories/search.repo.js';

function matchesTagFilter(tags: string[], requiredTags: string[]): boolean {
	if (requiredTags.length === 0) return true;
	const itemTagSet = new Set(tags.map((tag) => tag.toLowerCase()));
	return requiredTags.every((tag) => itemTagSet.has(tag.toLowerCase()));
}

function canViewPageByVisibility(
	row: PageRow,
	role: RbacRole | null | undefined
): boolean {
	return canViewPage(role, {
		path: row.path,
		visibility: row.visibility,
		publishState: row.publishState,
		status: row.publishState,
		organizationId: row.organizationId
	});
}

async function rankPages(
	input: SearchPagesInput,
	workspaceId: string,
	role?: RbacRole | null,
	reader?: Reader
): Promise<SearchResult[]> {
	const canSeePrivate = Boolean(role && hasPermission(role, 'pages:manage'));
	const [pages, candidates] = await Promise.all([
		findAllPages(workspaceId),
		searchPageCandidates({
			workspaceId,
			query: input.query,
			includePrivate: canSeePrivate,
			limit: input.limit
		})
	]);

	const candidateByPageId = new Map<string, SearchPageCandidate>(
		candidates.map((candidate) => [candidate.pageId, candidate])
	);
	const trimmedQuery = input.query.trim();
	const results: SearchResult[] = [];

	for (const page of pages) {
		if (!(reader ? canRead(reader, page) : canViewPageByVisibility(page, role))) continue;
		if (input.publishState !== 'all' && page.publishState !== input.publishState) continue;
		if (!matchesTagFilter(page.tags, input.tags)) continue;

		const candidate = candidateByPageId.get(page.id);
		const scored = scoreHybridSearchDocument(page, input.query, 0);
		const sqlBoost = candidate ? Math.min(Math.max(candidate.sqlScore, 0), 80) : 0;
		const domainScore = trimmedQuery.length === 0 ? 1 : scored.score;
		if (domainScore <= 0 && sqlBoost <= 0) continue;

		const score =
			trimmedQuery.length === 0
				? 1
				: Math.round((domainScore + sqlBoost) * 100) / 100;
		const matchedTerms =
			scored.matchedTerms.length > 0
				? scored.matchedTerms
				: candidate && trimmedQuery.length > 0
					? [trimmedQuery]
					: [];
		const matchType =
			candidate && candidate.ftsRank > 0 && scored.matchType === 'fuzzy'
				? 'bm25'
				: scored.matchType;

		results.push({
			id: page.id,
			path: page.path,
			title: page.title,
			description: page.description,
			tags: page.tags,
			publishState: page.publishState,
			snippet: extractContextSnippet(page.content, page.description, matchedTerms),
			score,
			matchType,
			matchedTerms,
			updatedAt: page.updatedAt
		});
	}

	return results
		.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
		.slice(0, input.limit);
}

export async function searchPages(
	input: SearchPagesInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null,
	reader?: Reader
): Promise<SearchResult[]> {
	const startedAt = Date.now();
	const results = await rankPages(input, workspaceId, role, reader);
	await recordSearchAnalytics({
		workspaceId,
		query: input.query,
		scope: 'page',
		resultCount: results.length,
		zeroResult: results.length === 0,
		durationMs: Date.now() - startedAt
	});
	return results;
}

export async function searchWorkspaceUnified(
	input: UnifiedSearchInput,
	workspaceId: string = DEFAULT_WORKSPACE_SLUG,
	role?: RbacRole | null,
	reader?: Reader
): Promise<UnifiedSearchResult[]> {
	const startedAt = Date.now();
	const includePages = input.scope === 'all' || input.scope === 'page';
	const includeNotes = input.scope === 'all' || input.scope === 'note';
	const includeTasks = input.scope === 'all' || input.scope === 'task';

	const [pageResults, notes, noteBm25, boards, tasks, taskBm25] = await Promise.all([
		includePages
			? rankPages(
					{
						query: input.query,
						tags: input.tags,
						publishState: input.publishState,
						limit: input.limit
					},
					workspaceId,
					role,
					reader
				)
			: Promise.resolve<SearchResult[]>([]),
		includeNotes ? findAllNotes(workspaceId) : Promise.resolve([]),
		includeNotes
			? searchNotesFullTextBm25(input.query, workspaceId)
			: Promise.resolve(new Map<string, number>()),
		includeTasks ? listBoardRows(workspaceId) : Promise.resolve([]),
		includeTasks ? listTasksByWorkspace(workspaceId) : Promise.resolve([]),
		includeTasks
			? searchTasksFullTextBm25(input.query, workspaceId)
			: Promise.resolve(new Map<string, number>())
	]);

	const results: UnifiedSearchResult[] = [];

	if (includePages) {
		for (const page of pageResults) {
			results.push({
				kind: 'page',
				id: page.id,
				title: page.title,
				subtitle: `/${page.path}`,
				href: `/${page.path}`,
				snippet: page.snippet,
				tags: page.tags,
				badge: page.publishState === 'draft' ? 'Draft' : undefined,
				score: page.score,
				matchType: page.matchType,
				matchedTerms: page.matchedTerms,
				updatedAt: page.updatedAt
			});
		}
	}

	if (includeNotes) {
		for (const note of notes) {
			if (!matchesTagFilter(note.tags, input.tags)) continue;
			const bm25Score = noteBm25.get(note.id) ?? 0;
			const scored = scoreHybridSearchDocument(
				{
					title: note.title || 'Untitled Note',
					path: note.isDaily ? `daily/${note.dailyDate}` : note.linkedPagePath,
					description: note.isDaily ? `Daily note ${note.dailyDate}` : '',
					tags: note.tags,
					content: note.content
				},
				input.query,
				bm25Score
			);
			if (scored.score <= 0) continue;

			results.push({
				kind: 'note',
				id: note.id,
				title: note.title || 'Untitled Note',
				subtitle: note.isDaily
					? `Daily Note · ${note.dailyDate}`
					: note.linkedPagePath
						? `Note · linked to /${note.linkedPagePath}`
						: 'Quick Note',
				href: `/_notes?id=${encodeURIComponent(note.id)}`,
				snippet: extractContextSnippet(note.content, '', scored.matchedTerms),
				tags: note.tags,
				badge: note.isArchived ? 'Archived' : note.isPinned ? 'Pinned' : undefined,
				score: scored.score,
				matchType: scored.matchType,
				matchedTerms: scored.matchedTerms,
				updatedAt: note.updatedAt
			});
		}
	}

	if (includeTasks) {
		const boardById = new Map(boards.map((board) => [board.id, board]));
		for (const task of tasks) {
			if (!matchesTagFilter(task.tags, input.tags)) continue;
			const board = boardById.get(task.boardId);
			const columnTitle =
				board?.columns.find((col) => col.id === task.columnId)?.title ?? task.columnId;
			const checklistText = task.checklist.map((item) => item.text).join('\n');
			const bm25Score = taskBm25.get(task.id) ?? 0;

			const scored = scoreHybridSearchDocument(
				{
					title: task.title,
					path: `${board?.title ?? 'kanban'}/${columnTitle}`,
					description: `${task.priority} ${task.assigneeName} ${task.dueDate}`.trim(),
					tags: task.tags,
					content: `${task.description}\n${checklistText}`.trim()
				},
				input.query,
				bm25Score
			);
			if (scored.score <= 0) continue;

			results.push({
				kind: 'task',
				id: task.id,
				title: task.title,
				subtitle: `${board?.title ?? 'Kanban'} · ${columnTitle}`,
				href: `/_kanban/${encodeURIComponent(task.boardId)}?task=${encodeURIComponent(task.id)}`,
				snippet: extractContextSnippet(task.description || checklistText, '', scored.matchedTerms),
				tags: task.tags,
				badge: columnTitle,
				secondaryBadge: task.priority,
				score: scored.score,
				matchType: scored.matchType,
				matchedTerms: scored.matchedTerms,
				updatedAt: task.updatedAt
			});
		}
	}

	const limited = results
		.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
		.slice(0, input.limit);

	await recordSearchAnalytics({
		workspaceId,
		query: input.query,
		scope: input.scope,
		resultCount: limited.length,
		zeroResult: limited.length === 0,
		durationMs: Date.now() - startedAt
	});

	return limited;
}
