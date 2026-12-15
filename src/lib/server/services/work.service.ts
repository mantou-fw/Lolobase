import { isDoneColumn } from '../../domain/kanban/kanban-order.js';
import type { McpScope } from '../../domain/mcp/mcp.types.js';
import { canAccessPage, hasPermission } from '../../domain/rbac/rbac.policy.js';
import type { RbacRole } from '../../domain/rbac/rbac.types.js';
import { orderTasks, type WorkBrief, type WorkSource, type WorkTask } from '../../domain/work/work.js';
import { pendingReviews } from '../repositories/approval.repo.js';
import { listOpenDiscussions } from '../repositories/comment.repo.js';
import { listBoardRows, listTaskHeaders, listTasksByWorkspace } from '../repositories/kanban.repo.js';
import { findAllNotes, listActiveNoteHeaders } from '../repositories/note.repo.js';
import { findAllPages, findPageSummaries } from '../repositories/page.repo.js';
import { answerFromSources, parseQuestion, type WorkDocument } from './work-answer.js';

export interface WorkContext {
	workspaceId: string;
	user: { id: string; name: string };
	role: RbacRole;
	scopes?: McpScope[];
}

function recent(a: WorkSource, b: WorkSource) {
	return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

// Apply visibility before computing counts, ranking or following any links.
// Browser roles use the same read policy as the Notes and Kanban routes.
// A token additionally needs the corresponding read scope for each source.
async function collect(ctx: WorkContext, includeBodies: boolean): Promise<WorkDocument[]> {
	const { workspaceId: ws, role, user, scopes } = ctx;
	const allowed = (scope: McpScope) => !scopes || scopes.includes(scope);
	if (!hasPermission(role, 'pages:read') || !allowed('pages:read') || !allowed('mcp:read')) {
		throw new Error('Workspace read access required');
	}
	const [pages, notes, boards, tasks, comments, reviews] = await Promise.all([
		includeBodies ? findAllPages(ws) : findPageSummaries(ws),
		!allowed('notes:read') ? [] : includeBodies ? findAllNotes(ws) : listActiveNoteHeaders(ws),
		allowed('tasks:read') ? listBoardRows(ws) : [],
		!allowed('tasks:read') ? [] : includeBodies ? listTasksByWorkspace(ws) : listTaskHeaders(ws),
		allowed('comments:read') && hasPermission(role, 'comments:read') ? listOpenDiscussions(ws) : [],
		allowed('approvals:read') ? pendingReviews(ws) : []
	]);
	const docs: WorkDocument[] = [];
	const byId = new Map<string, WorkSource>();
	const byPath = new Map<string, string>();
	const byPageLinks = new Map<string, string[]>();
	for (const page of pages) {
		if (!canAccessPage(role, 'pages:read', page.path)) continue;
		const source: WorkSource = {
			kind: 'page', id: page.id, title: page.title, pagePath: page.path, href: '/' + page.path,
			detail: (page.publishState === 'draft' ? 'Draft · ' : '') + '/' + page.path, updatedAt: page.updatedAt
		};
		byId.set(page.id, source);
		byPath.set(page.path, page.id);
		const links: string[] = [];
		byPageLinks.set(page.id, links);
		docs.push({
			source, tags: page.tags, pinned: page.isPinned, links,
			body: 'content' in page && typeof page.content === 'string' ? page.content : '', description: page.description
		});
	}
	if (includeBodies) {
		for (const page of pages) {
			if (!('outboundTargets' in page) || !Array.isArray(page.outboundTargets)) continue;
			const links = byPageLinks.get(page.id);
			for (const path of page.outboundTargets) {
				const targetId = byPath.get(path);
				if (targetId) links?.push(targetId);
			}
		}
	}
	for (const note of notes) {
		if (note.isArchived) continue;
		const source: WorkSource = {
			kind: 'note', id: note.id, title: note.title || 'Untitled Note',
			href: '/_notes?id=' + encodeURIComponent(note.id), updatedAt: note.updatedAt,
			detail: (note.isDaily ? 'Daily note' : 'Note') + ' · ' + note.authorName
		};
		byId.set(note.id, source);
		docs.push({
			source, tags: note.tags, pinned: note.isPinned, body: note.content,
			links: [byPath.get(note.linkedPagePath) ?? '']
		});
	}
	const byBoard = new Map(boards.map((b) => [b.id, b]));
	for (const task of tasks) {
		const board = byBoard.get(task.boardId);
		const column = board?.columns.find((col) => col.id === task.columnId);
		if (!board || !column) continue;
		const source: WorkTask = {
			kind: 'task', id: task.id, title: task.title, updatedAt: task.updatedAt,
			href: `/_kanban/${encodeURIComponent(board.id)}?task=${encodeURIComponent(task.id)}`,
			detail: board.title + ' · ' + column.title,
			priority: task.priority, dueDate: task.dueDate, assignee: task.assigneeName || 'Unassigned',
			mine: task.assigneeId === user.id, done: isDoneColumn(column),
			columnId: column.id, position: task.position, doneColumnId: board.columns.find(isDoneColumn)?.id
		};
		docs.push({
			source, tags: task.tags,
			body: includeBodies ? [task.description, ...task.checklist.map((i) => i.text)].join('\n') : '',
			links: [byPath.get(task.linkedPagePath) ?? '', byId.get(task.linkedNoteId)?.kind === 'note' ? task.linkedNoteId : '']
		});
	}
	for (const c of comments) {
		const page = byId.get(c.pageId);
		if (page?.kind !== 'page') continue;
		docs.push({
			source: {
				kind: 'comment', id: c.id, title: c.body.slice(0, 120), updatedAt: c.updatedAt,
				href: page.href + '#comments-section', detail: c.authorName + ' · ' + page.title, pagePath: page.pagePath
			},
			body: c.body, tags: [], links: [page.id]
		});
	}
	for (const r of reviews) {
		const page = byId.get(r.pageId);
		if (page?.kind !== 'page' || page.pagePath !== r.pagePath) continue;
		docs.push({
			source: {
				kind: 'review', id: r.id, title: r.proposedTitle, updatedAt: r.createdAt, pagePath: r.pagePath,
				href: '/_approvals#' + encodeURIComponent(r.id), detail: 'Pending · ' + r.authorName
			},
			body: '', tags: [], links: [page.id]
		});
	}
	return docs;
}

export async function getWorkBrief(ctx: WorkContext, { date, mine }: { date: string; mine: boolean }): Promise<WorkBrief> {
	const docs = await collect(ctx, false);
	const sources = docs.map((d) => d.source).sort(recent);
	const tasks = sources.filter((s): s is WorkTask => s.kind === 'task')
		.filter((t) => !t.done && (!mine || t.mine)).sort(orderTasks(date));
	return {
		date, mine, open: tasks.length,
		overdue: tasks.filter((t) => t.dueDate && t.dueDate < date).length,
		today: tasks.filter((t) => t.dueDate === date).length,
		tasks: tasks.slice(0, 20),
		reviews: sources.filter((s) => s.kind === 'review').slice(0, 6),
		discussions: sources.filter((s) => s.kind === 'comment').slice(0, 6),
		recent: sources.filter((s) => s.kind === 'page' || s.kind === 'note' || s.kind === 'task').slice(0, 10),
		pinned: docs.filter((d) => d.pinned).map((d) => d.source).sort(recent).slice(0, 8)
	};
}

export async function askWorkspace(ctx: WorkContext, input: { date: string; mine: boolean; question: string; timeZone?: string }) {
	const filter = parseQuestion(input.question, input.mine);
	// Structured queries (deadlines, assignments, recent activity) only need headers.
	const bodies = Boolean(filter.query) || (filter.kind !== 'task' && !filter.changed);
	return answerFromSources(await collect(ctx, bodies), input, filter);
}
