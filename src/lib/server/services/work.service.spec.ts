import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaskSchema } from '../../domain/kanban/kanban.schema.js';
import { createNoteSchema, dailyDateSchema } from '../../domain/note/note.schema.js';
import { createPageSchema, pagePathSchema } from '../../domain/page/page.schema.js';
import { askSchema } from '../../domain/work/work.js';
import { closeDb } from '../db/client.js';
import { handleMcpRpcMessage } from '../mcp/protocol.js';
import { savedQuestions, setSavedQuestion } from '../repositories/work.repo.js';
import { getPendingProposalCount, listWorkspaceProposals, reviewEditProposal, submitEditProposal } from './approval.service.js';
import { getWorkspaceSettings, updateWorkspaceSettings } from './settings.service.js';
import { registerUser } from './auth.service.js';
import { addPageComment, toggleCommentResolved } from './comment.service.js';
import { createTask, getBoardWithTasks, listWorkspaceBoards, moveTask } from './kanban.service.js';
import { authenticateMcpBearerToken, createMcpToken, type AuthenticatedMcpContext } from './mcp-token.service.js';
import { createNote, openOrCreateDailyNote, toggleNoteArchive } from './note.service.js';
import { createPage, getHomePageDetail, getPageDetailByPath, listPageSummaries, updatePage } from './page.service.js';
import { resolveRoleBySlug } from './rbac.service.js';
import { listTagsWithCounts } from './tag.service.js';
import { comparePageVersions, getPageVersionHistory } from './version.service.js';
import { answerFromSources, type WorkDocument } from './work-answer.js';
import { askWorkspace, getWorkBrief, type WorkContext } from './work.service.js';

describe('local work intelligence', () => {
	const input = { date: '2026-12-15', mine: false };
	const ws = 'default';
	let ctx: WorkContext;
	let mcp: AuthenticatedMcpContext;
	let taskId: string;
	let boardId: string;
	let pageId: string;
	let noteId: string;
	let commentId: string;
	let proposalId: string;
	const page = createPageSchema.parse({
		path: 'project/atlas', title: 'Atlas rollout', tags: ['atlas-only'],
		content: 'Opening remarks.\nThe Atlas launch window is Friday.\n[[home]]'
	});
	const ask = (question: string, context = ctx) => askWorkspace(context, { ...input, question });
	const rpc = async (name: string, args: Record<string, unknown>, context = mcp) => {
		const result = (await handleMcpRpcMessage(context, {
			jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args }
		}))?.result as { isError?: boolean; content: Array<{ text: string }> };
		return result;
	};

	beforeAll(async () => {
		process.env.WIKI_DB_URL = 'mem://';
		await closeDb();
		const [{ user }, other] = await Promise.all(['one', 'two'].map((name) =>
			registerUser({ name, email: name + '@example.org', password: 'password123' })));
		if (user.role !== 'admin' || other.user.role !== 'editor') throw new Error('First user race');
		const role = await resolveRoleBySlug('reviewer');
		ctx = { user, role, workspaceId: ws };
		const issued = await createMcpToken({
			name: 'Brief', workspaceId: ws, expirationPreset: '1h', customExpiresAt: '',
			scopes: ['mcp:read', 'pages:read', 'mcp:write', 'tasks:read', 'tasks:write']
		}, user);
		const auth = await authenticateMcpBearerToken('Bearer ' + issued.plaintextToken);
		if (!auth.ok) throw new Error(auth.message);
		mcp = auth.context;
		pageId = (await createPage(page)).id;
		noteId = (await createNote(createNoteSchema.parse({
			title: 'Atlas meeting', content: 'Schedule a dry run', linkedPagePath: page.path, isPinned: true
		}), user)).id;
		commentId = (await addPageComment({
			pagePath: page.path, quoteText: '', parentId: '', sectionId: '', body: 'Who can review this?'
		}, user)).id;
		proposalId = (await submitEditProposal({
			...page, pagePath: page.path, content: 'An older revision'
		}, user)).id;
		boardId = (await listWorkspaceBoards())[0].id;
		for (const [title, dueDate, columnId, mine] of [
			['Atlas release', '2026-12-12', 'todo', true],
			['Finalize budget', input.date, 'todo', false],
			['Complete archive', '2026-12-01', 'done', true],
			['Write report', '2026-12-16', 'todo', false]
		] as const) {
			const task = await createTask(createTaskSchema.parse({
				title, boardId, columnId, dueDate, assigneeId: mine ? user.id : other.user.id,
				assigneeName: mine ? user.name : other.user.name,
				linkedNoteId: mine ? noteId : '', linkedPagePath: mine ? page.path : '',
				checklist: [{ id: '1', text: 'Retain me', done: true }]
			}), user.name);
			if (title === 'Atlas release') taskId = task.id;
		}
	});

	afterAll(async () => { await closeDb(); delete process.env.WIKI_DB_URL; });

	it('ranks open work across columns, respects date boundaries and separates assignments', async () => {
		const brief = await getWorkBrief(ctx, input);
		expect(brief).toMatchObject({ open: 3, overdue: 1, today: 1 });
		expect(brief.tasks.map((t) => t.title)).toEqual(['Atlas release', 'Finalize budget', 'Write report']);
		expect(brief.reviews[0].id).toBe(proposalId);
		expect(brief.discussions[0].id).toBe(commentId);
		expect((await getWorkBrief(ctx, { ...input, mine: true })).open).toBe(1);
		expect((await getWorkBrief({ ...ctx, workspaceId: 'elsewhere' }, input)).recent).toEqual([]);
	});

	it('answers factual questions with citations and direct links', async () => {
		expect((await ask('What is overdue?')).evidence.map((e) => e.source.id)).toEqual([taskId]);
		expect((await ask('Who owns Atlas release?')).summary).toContain('one [1]');
		expect((await ask('Which tasks are due today?')).evidence[0].source.title).toBe('Finalize budget');
		expect((await ask('Due tomorrow')).evidence[0].source.title).toBe('Write report');
		expect((await ask('What needs review?')).evidence[0].source.id).toBe(proposalId);
		const answer = await ask('Atlas launch window');
		expect(answer.summary).toContain('The Atlas launch window is Friday.');
		expect(answer.evidence[0].source.id).toBe(pageId);
		expect(answer.evidence[0].related.map((r) => r.id)).toContain(noteId);
		expect((await ask('xyzzyabsentword')).matches).toBe(0);
	});

	it('excludes denied paths from metadata, relationships, counts and pending reviews', async () => {
		const role = { ...ctx.role, pageRules: [{
			effect: 'deny' as const, match: 'subtree' as const, path: 'project', permissions: ['pages:read' as const]
		}] };
		const limited = { ...ctx, role };
		for (const result of [
			await getWorkBrief(limited, input), await ask('Atlas', limited),
			await listPageSummaries(ws, role), await getPageDetailByPath('home', ws, role),
			await getHomePageDetail(ws, role), await listTagsWithCounts(ws, role)
		]) {
			expect(JSON.stringify(result)).not.toMatch(/project\/atlas|Atlas rollout|atlas-only|Who can review/);
		}
		expect(await getPendingProposalCount(ws, role)).toBe(0);
		expect(await listWorkspaceProposals(ws, 'all', role)).toEqual([]);
		const version = (await getPageVersionHistory(page.path))!.versions[0];
		await expect(comparePageVersions(version.id, version.id, ws, role)).rejects.toThrow();
		await expect(comparePageVersions(version.id, version.id, 'elsewhere', ctx.role)).rejects.toThrow();
		await expect(toggleCommentResolved(commentId, true, ws, role)).rejects.toThrow();
		await expect(toggleCommentResolved(commentId, true, 'elsewhere', ctx.role)).rejects.toThrow();
	});

	it('scopes direct and related agent results and preserves fields on a partial patch', async () => {
		const brief = await rpc('get_work_brief', input);
		expect(brief.isError).toBeUndefined();
		expect((await rpc('get_kanban_board', { boardId })).content[0].text).not.toContain(noteId);
		expect(brief.content[0].text).not.toMatch(/Atlas meeting|Who can review|Pending ·/);
		const answer = await rpc('ask_workspace', { question: 'Atlas' });
		expect(answer.content[0].text).toContain('Atlas release');
		expect(answer.content[0].text).not.toContain(noteId);
		const pagesOnly: AuthenticatedMcpContext = {
			...mcp, token: { ...mcp.token, scopes: ['mcp:read', 'pages:read'] }
		};
		expect((await rpc('get_work_brief', input, pagesOnly)).content[0].text).not.toContain(taskId);
		expect((await rpc('ask_workspace', { question: 'Atlas' }, pagesOnly)).content[0].text).not.toContain(taskId);
		const limited = { ...mcp, token: { ...mcp.token, scopes: mcp.token.scopes.filter((s) => s !== 'pages:read') } };
		expect((await rpc('get_work_brief', input, limited)).isError).toBe(true);
		expect((await rpc('ask_workspace', { question: '' })).isError).toBe(true);
		const patch = await rpc('update_kanban_task', { id: taskId, priority: 'high' });
		expect(JSON.parse(patch.content[0].text)).toMatchObject({
			title: 'Atlas release', priority: 'high', dueDate: '2026-12-12',
			checklist: [{ id: '1', text: 'Retain me', done: true }]
		});
	});

	it('handles focus, team assignments and calendar questions', async () => {
		expect((await ask('What should I focus on today?')).evidence[0].source.id).toBe(taskId);
		expect((await ask('My open tasks')).matches).toBe(1);
		expect((await ask('What do I need to do today?')).evidence[0].source.id).toBe(taskId);
		expect((await ask('What’s on my plate?')).matches).toBe(1);
		expect((await ask('---')).matches).toBe(0);
		expect((await ask('Tasks assigned to me')).matches).toBe(1);
		expect((await ask('What is due this week?')).matches).toBe(2);
		expect((await ask('Which tasks are completed?')).matches).toBe(1);
	});

	it('uses the local calendar and cites the latest matching change even when an older title scores higher', () => {
		const page = (title: string, updatedAt: string): WorkDocument => ({
			source: { kind: 'page', title, id: title, updatedAt, href: '/home', detail: '' },
			body: 'Atlas', tags: [], links: []
		});
		const docs = [
			page('Atlas', '2026-12-14T16:30:00.000Z'),
			page('Release', '2026-12-15T12:00:00.000Z'),
			page('Tomorrow', '2026-12-15T16:00:00.000Z'),
			page('Yesterday', '2026-12-14T15:59:00.000Z')
		];
		const result = answerFromSources(docs, {
			...input, question: 'What changed today about Atlas?', timeZone: 'Asia/Taipei'
		});
		expect(result.evidence.map((e) => e.source.title)).toEqual(['Release', 'Atlas']);
		expect(result.summary).toContain('“Release” [1]');
	});

	it('saves only the question per user and workspace and removes it idempotently', async () => {
		for (let i = 0; i < 2; i++) await setSavedQuestion(ws, ctx.user.id, 'Atlas', true);
		expect(await savedQuestions(ws, ctx.user.id)).toEqual(['Atlas']);
		expect(await savedQuestions('elsewhere', ctx.user.id)).toEqual([]);
		expect(await savedQuestions(ws, 'user:other')).toEqual([]);
		await setSavedQuestion(ws, ctx.user.id, 'Atlas', false);
		expect(await savedQuestions(ws, ctx.user.id)).toEqual([]);
	});

	it('moves and reindexes the entire column and drops completed, resolved and archived records', async () => {
		await moveTask({ id: taskId, targetColumnId: 'done', targetIndex: 0 });
		await toggleCommentResolved(commentId, true, ws, ctx.role);
		await toggleNoteArchive(noteId, true);
		const board = await getBoardWithTasks(boardId);
		for (const col of ['todo', 'done']) {
			expect(board?.tasks.filter((t) => t.columnId === col).map((t) => t.position)).toEqual([0, 1]);
		}
		const brief = await getWorkBrief(ctx, input);
		expect(brief.overdue).toBe(0);
		expect(brief.discussions).toEqual([]);
		expect(brief.pinned.map((s) => s.id)).not.toContain(noteId);
		expect((await ask('Atlas notes')).matches).toBe(0);
	});

	it('coalesces concurrent daily notes from people and scoped agents', async () => {
		const daily = { date: '2026-12-16' };
		const scoped: AuthenticatedMcpContext = {
			...mcp, token: { ...mcp.token, scopes: ['mcp:read', 'mcp:write', 'notes:read', 'notes:write'] }
		};
		const [a, b, c] = await Promise.all([
			openOrCreateDailyNote(daily.date, ctx.user),
			openOrCreateDailyNote(daily.date, ctx.user),
			rpc('open_daily_note', daily, scoped)
		]);
		expect(a.note.id).toBe(b.note.id);
		expect(JSON.parse(c.content[0].text).id).toBe(a.note.id);
		expect((await rpc('open_daily_note', daily)).isError).toBe(true);
	});

	it('serializes simultaneous task patches without dropping either update', async () => {
		await Promise.all([
			rpc('update_kanban_task', { id: taskId, title: 'Revised release' }),
			rpc('update_kanban_task', { id: taskId, priority: 'urgent' })
		]);
		const updated = (await getBoardWithTasks(boardId))?.tasks.find((t) => t.id === taskId);
		expect(updated).toMatchObject({ title: 'Revised release', priority: 'urgent', dueDate: '2026-12-12' });
	});

	it('enforces required review for editors and their MCP tokens', async () => {
		const settings = await getWorkspaceSettings();
		const role = await resolveRoleBySlug('editor');
		await updateWorkspaceSettings({ ...settings, requireApprovalForEdits: true });
		try {
			await expect(updatePage({ ...page, currentPath: page.path }, ws, role)).rejects.toThrow('requires approval');
			const editor: AuthenticatedMcpContext = {
				...mcp, role, token: { ...mcp.token, scopes: ['mcp:write', 'pages:write'] }
			};
			const result = await rpc('update_page', { path: page.path, content: 'Overwrite' }, editor);
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain('requires approval');
		} finally {
			await updateWorkspaceSettings(settings);
		}
	});

	it('prevents stale approval from replacing newer content', async () => {
		await updatePage({ ...page, currentPath: page.path, content: 'A newer revision' });
		await expect(reviewEditProposal({ proposalId, decision: 'approve', reviewNote: '' },
			{ ...ctx.user, role: 'reviewer', rbacRole: ctx.role })).rejects.toThrow('changed');
		expect((await getPageDetailByPath(page.path))?.content).toBe('A newer revision');
	});

	it('validates record types, system routes, dates and time zones', async () => {
		await expect(getBoardWithTasks(noteId)).rejects.toThrow('record ID');
		expect(pagePathSchema.safeParse('_work').success).toBe(false);
		expect(askSchema.safeParse({ question: 'due', timeZone: 'missing-zone' }).success).toBe(false);
		expect(dailyDateSchema.safeParse('2026-02-29').success).toBe(false);
		expect(createTaskSchema.safeParse({ title: 'x', boardId, columnId: 'todo', dueDate: '2026-02-30' }).success).toBe(false);
	});
});
