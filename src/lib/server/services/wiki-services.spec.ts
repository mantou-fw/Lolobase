import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderExcalidrawSceneToSvg } from '../../domain/drawing/excalidraw-svg.js';
import { closeTestDatabase, hasTestDatabaseUrl, resetTestDatabase } from '../db/test-helpers.js';
import {
	getPendingProposalCount,
	listWorkspaceProposals,
	reviewEditProposal,
	submitEditProposal
} from './approval.service.js';
import {
	changeUserRole,
	loginUser,
	registerUser,
	verifyNativeAccessToken
} from './auth.service.js';
import { createWorkspaceBackup } from './backup.service.js';
import {
	addPageComment,
	getPageCommentThreads,
	removeComment,
	toggleCommentResolved
} from './comment.service.js';
import { createDrawing, deleteDrawing, updateDrawing } from './drawing.service.js';
import { createFolder, deleteFolder, renameFolder } from './folder.service.js';
import { buildKnowledgeGraph } from './graph.service.js';
import { handleMcpRpcMessage } from '../mcp/protocol.js';
import { renderMarkdownDocument } from './markdown.service.js';
import {
	authenticateMcpBearerToken,
	createMcpToken,
	deleteMcpToken,
	listMcpTokens,
	revokeMcpToken
} from './mcp-token.service.js';
import {
	createCustomRole,
	deleteCustomRole,
	listRolesWithUsage,
	resolveRoleBySlug,
	updateRole
} from './rbac.service.js';
import {
	createPage,
	deletePage,
	getPageDetailByPath,
	getSidebarTree,
	movePagePath,
	togglePageLocked,
	togglePagePinned,
	updatePage
} from './page.service.js';
import {
	createBoard,
	createTask,
	deleteBoard,
	deleteTask,
	getBoardWithTasks,
	listWorkspaceBoards,
	moveTask,
	updateBoard,
	updateTask
} from './kanban.service.js';
import {
	createNote,
	deleteNote,
	extractNoteToKanbanTask,
	getNoteDetail,
	listWorkspaceNotes,
	openOrCreateDailyNote,
	promoteNoteToWikiPage,
	toggleNoteArchive,
	toggleNoteChecklistItem,
	toggleNotePin,
	updateNote
} from './note.service.js';
import { searchPages, searchWorkspaceUnified } from './search.service.js';
import { getWorkspaceSettings, getWorkspaceStats, updateWorkspaceSettings } from './settings.service.js';
import { deleteTagAcrossPages, listTagsWithCounts, renameTagAcrossPages } from './tag.service.js';
import { getPageVersionHistory, restorePageVersion } from './version.service.js';
import {
	createWorkspace,
	deleteWorkspace,
	listWorkspacesWithCounts,
	updateWorkspace
} from './workspace.service.js';

describe.skipIf(!hasTestDatabaseUrl())('PostgreSQL wiki services integration', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('boots with seeded starter KB pages, tree, and graph relations', async () => {
		const home = await getPageDetailByPath('home');
		expect(home).not.toBeNull();
		expect(home?.title).toContain('Welcome');
		expect(home?.outboundLinks.length).toBeGreaterThan(0);

		const tree = await getSidebarTree();
		expect(tree.length).toBeGreaterThan(0);

		const graph = await buildKnowledgeGraph();
		expect(graph.nodes.length).toBeGreaterThanOrEqual(5);
		expect(graph.edges.length).toBeGreaterThan(0);
	});

	it('creates, updates, versions, diffs, restores, moves, and deletes pages cleanly', async () => {
		const created = await createPage({
			path: 'notes/testing-postgresql',
			title: 'Testing PostgreSQL',
			description: 'Integration test note',
			icon: '🧪',
			content: '# Testing\n\nLinks to [[home]] and [[notes/missing-page]].',
			tags: ['testing', 'postgresql'],
			publishState: 'published',
			reason: 'Initial test'
		});

		expect(created.path).toBe('notes/testing-postgresql');
		expect(created.versionCount).toBe(1);
		expect(created.outboundLinks.some((ref) => ref.path === 'home')).toBe(true);

		const graphWithBroken = await buildKnowledgeGraph();
		expect(
			graphWithBroken.brokenLinks.some(
				(link) => link.sourcePath === 'notes/testing-postgresql' && link.targetPath === 'notes/missing-page'
			)
		).toBe(true);

		const updated = await updatePage({
			currentPath: 'notes/testing-postgresql',
			path: 'notes/testing-postgresql',
			title: 'Testing PostgreSQL v2',
			description: 'Updated description',
			icon: '🧪',
			content: '# Testing v2\n\nUpdated body referencing [[home]].',
			tags: ['testing', 'postgresql'],
			publishState: 'published',
			reason: 'Refined content'
		});
		expect(updated.versionCount).toBe(2);

		const history = await getPageVersionHistory('notes/testing-postgresql');
		expect(history?.versions.length).toBe(2);
		const v1 = history?.versions.find((v) => v.versionNumber === 1);
		expect(v1).toBeDefined();

		const restored = await restorePageVersion('notes/testing-postgresql', v1!.id);
		expect(restored.newVersionNumber).toBe(3);

		const moved = await movePagePath('notes/testing-postgresql', 'notes/archived-test');
		expect(moved.path).toBe('notes/archived-test');
		expect(await getPageDetailByPath('notes/testing-postgresql')).toBeNull();

		await togglePagePinned('notes/archived-test', true);
		await togglePageLocked('notes/archived-test', true);
		await expect(deletePage('notes/archived-test')).rejects.toThrow(/Unlock/);

		await togglePageLocked('notes/archived-test', false);
		const deleted = await deletePage('notes/archived-test');
		expect(deleted.deletedPath).toBe('notes/archived-test');
	});

	it('searches pages, manages tags, updates settings, and exports secret-free backups', async () => {
		const results = await searchPages({
			query: 'PostgreSQL',
			tags: [],
			publishState: 'published',
			limit: 10
		});
		expect(results.some((r) => r.path === 'architecture/postgresql')).toBe(true);

		// Hybrid fuzzy typo tolerance + PostgreSQL full-text search ranking
		const typoResults = await searchPages({
			query: 'Postgressql',
			tags: [],
			publishState: 'published',
			limit: 10
		});
		expect(typoResults.some((r) => r.path === 'architecture/postgresql')).toBe(true);

		const prefixResults = await searchPages({
			query: 'Postgre',
			tags: [],
			publishState: 'published',
			limit: 10
		});
		expect(prefixResults.some((r) => r.path === 'architecture/postgresql')).toBe(true);

		await renameTagAcrossPages('workflow', 'getting-started');
		const tagsAfterRename = await listTagsWithCounts();
		expect(tagsAfterRename.some((t) => t.tag === 'getting-started')).toBe(true);

		await deleteTagAcrossPages('getting-started');
		const tagsAfterDelete = await listTagsWithCounts();
		expect(tagsAfterDelete.some((t) => t.tag === 'getting-started')).toBe(false);

		const updatedSettings = await updateWorkspaceSettings({
			siteTitle: 'My Local KB',
			siteDescription: 'Private documentation vault',
			homePath: 'home',
			showDraftsInSidebar: true,
			requireApprovalForEdits: false
		});
		expect(updatedSettings.siteTitle).toBe('My Local KB');
		expect((await getWorkspaceSettings()).siteTitle).toBe('My Local KB');

		const stats = await getWorkspaceStats();
		expect(stats.pageCount).toBeGreaterThanOrEqual(5);

		const backup = await createWorkspaceBackup();
		const serialized = JSON.stringify(backup);
		expect(backup.pages.length).toBeGreaterThanOrEqual(5);
		expect(serialized).not.toContain('WIKI_SESSION_SECRET');
		expect(serialized).not.toContain('WIKI_ADMIN_PASSPHRASE');
	});

	it('isolates pages, trees, search, tags, and graph across multiple workspaces', async () => {
		const eng = await createWorkspace({
			slug: 'engineering',
			name: 'Engineering KB',
			description: 'Internal architecture and runbooks',
			icon: '⚙️',
			homePath: 'home',
			seedStarterPage: true
		});

		expect(eng.slug).toBe('engineering');
		const engHome = await getPageDetailByPath('home', 'engineering');
		const defaultHome = await getPageDetailByPath('home', 'default');
		expect(engHome?.title).toContain('Engineering KB');
		expect(defaultHome?.title).toContain('Welcome to Your Local Wiki KB');

		await createPage(
			{
				path: 'runbooks/deploy',
				title: 'Deploy Runbook',
				description: 'Zero-downtime deployment steps',
				icon: '🚀',
				content: '# Deploy\n\nSee [[home]].',
				tags: ['runbook', 'ops'],
				publishState: 'published',
				reason: 'Initial runbook'
			},
			'engineering'
		);

		const engSearch = await searchPages(
			{ query: 'Runbook', tags: [], publishState: 'all', limit: 10 },
			'engineering'
		);
		const defaultSearch = await searchPages(
			{ query: 'Runbook', tags: [], publishState: 'all', limit: 10 },
			'default'
		);
		expect(engSearch.some((r) => r.path === 'runbooks/deploy')).toBe(true);
		expect(defaultSearch.some((r) => r.path === 'runbooks/deploy')).toBe(false);

		const engGraph = await buildKnowledgeGraph('engineering');
		expect(engGraph.nodes.length).toBe(2);
		expect(engGraph.edges.length).toBe(1);

		const updatedWs = await updateWorkspace({
			slug: 'engineering',
			name: 'Platform Engineering',
			description: 'Updated description',
			icon: '🛠️',
			homePath: 'home',
			showDraftsInSidebar: true,
			requireApprovalForEdits: false
		});
		expect(updatedWs.name).toBe('Platform Engineering');

		const allWorkspaces = await listWorkspacesWithCounts();
		const listedEng = allWorkspaces.find((w) => w.slug === 'engineering');
		expect(listedEng?.pageCount).toBe(2);

		await expect(deleteWorkspace('default')).rejects.toThrow(/default workspace cannot be deleted/i);

		const removed = await deleteWorkspace('engineering');
		expect(removed.deletedSlug).toBe('engineering');
		expect(await getPageDetailByPath('runbooks/deploy', 'engineering')).toBeNull();
		expect(await getPageDetailByPath('home', 'default')).not.toBeNull();
	});

	it('creates, renames, and deletes explicit folders in the sidebar tree', async () => {
		const folder = await createFolder({ path: 'projects/alpha', label: 'Alpha', icon: '🗂️' });
		expect(folder.path).toBe('projects/alpha');

		const tree = await getSidebarTree();
		const projectsNode = tree.find((n) => n.path === 'projects');
		expect(projectsNode?.children.some((c) => c.path === 'projects/alpha')).toBe(true);

		await renameFolder({ fromPath: 'projects/alpha', toPath: 'projects/beta', label: 'Beta' });
		const treeAfterRename = await getSidebarTree();
		const projectsAfter = treeAfterRename.find((n) => n.path === 'projects');
		expect(projectsAfter?.children.some((c) => c.path === 'projects/beta')).toBe(true);

		await deleteFolder('projects/beta');
		const treeAfterDelete = await getSidebarTree();
		const projectsFinal = treeAfterDelete.find((n) => n.path === 'projects');
		expect(projectsFinal?.children.some((c) => c.path === 'projects/beta') ?? false).toBe(false);
	});

	it('authenticates users via PostgreSQL scrypt sessions and roles', async () => {
		const first = await registerUser({
			name: 'Alice Admin',
			email: 'alice@local.kb',
			password: 'password123'
		});
		expect(first.user.role).toBe('admin');
		expect(first.accessToken.length).toBeGreaterThan(20);
		expect(JSON.stringify(first.user)).not.toContain('password123');

		const second = await registerUser({
			name: 'Bob Editor',
			email: 'bob@local.kb',
			password: 'password456'
		});
		expect(second.user.role).toBe('editor');

		const loggedIn = await loginUser({ email: 'bob@local.kb', password: 'password456' });
		expect(loggedIn.user.email).toBe('bob@local.kb');

		await expect(
			loginUser({ email: 'bob@local.kb', password: 'wrong-password' })
		).rejects.toThrow(/Invalid email or password/);

		const verified = await verifyNativeAccessToken(loggedIn.accessToken);
		expect(verified?.email).toBe('bob@local.kb');

		const demoted = await changeUserRole(second.user.id, 'viewer');
		expect(demoted.role).toBe('viewer');
	});

	it('renders Mermaid, KaTeX, PlantUML, Kroki, and Excalidraw blocks safely', async () => {
		const embedId = '11111111-1111-4111-8111-111111111111';
		const md = [
			'Inline math $E = mc^2$ and block:',
			'$$\\sqrt{\\pi} = \\frac{1}{2}$$',
			'```mermaid\nflowchart LR\n  A --> B\n```',
			'```plantuml\n@startuml\nAlice -> Bob: Hi\n@enduml\n```',
			'```graphviz\ndigraph G { A -> B }\n```',
			`\`\`\`excalidraw\ndrawing:${embedId}\n\`\`\``
		].join('\n\n');

		const rendered = renderMarkdownDocument(md);
		expect(rendered.html).toContain('katex');
		expect(rendered.html).toContain('viewBox="0 0 400000 1080"');
		expect(rendered.html).toContain('wiki-mermaid');
		expect(rendered.html).toContain('/_api/diagrams/kroki/plantuml/');
		expect(rendered.html).toContain('/_api/diagrams/kroki/graphviz/');
		expect(rendered.html).not.toMatch(/\/_api\/diagrams\/kroki\/graphviz\/[^"]*=/);
		// Legacy drawing: prefix is stripped; only a valid UUID is emitted.
		expect(rendered.html).toContain(`data-drawing-id="${embedId}"`);
		expect(rendered.html).not.toContain('drawing:sample123');

		const legacyInvalid = renderMarkdownDocument('```excalidraw\ndrawing:sample123\n```');
		expect(legacyInvalid.html).not.toContain('data-drawing-id="drawing:sample123"');

		const drawing = await createDrawing(
			{
				title: 'System Sketch',
				description: 'Test canvas',
				sceneJson: JSON.stringify({
					type: 'excalidraw',
					version: 2,
					source: 'test',
					elements: [
						{
							id: 'r1',
							type: 'rectangle',
							x: 10,
							y: 20,
							width: 120,
							height: 60,
							strokeColor: '#3b82f6',
							backgroundColor: 'transparent',
							strokeWidth: 2,
							opacity: 100
						}
					],
					appState: { viewBackgroundColor: 'transparent', gridSize: 20 }
				})
			},
			'Alice Admin'
		);
		expect(drawing.elementCount).toBe(1);
		expect(renderExcalidrawSceneToSvg(drawing.scene)).toContain('<rect');

		const updated = await updateDrawing({
			id: drawing.id,
			title: 'System Sketch v2',
			description: 'Updated',
			sceneJson: drawing.sceneJson
		});
		expect(updated.title).toBe('System Sketch v2');
		await deleteDrawing(drawing.id);
	});

	it('supports comments, inline annotations, threaded replies, and pending edit approvals', async () => {
		const actor = { id: 'user:test', name: 'Bob Editor', role: 'editor' as const };
		const admin = { id: 'user:admin', name: 'Alice Admin', role: 'admin' as const };

		const annotation = await addPageComment(
			{
				pagePath: 'home',
				body: 'Should we clarify this bullet?',
				quoteText: 'PostgreSQL + pgvector',
				parentId: '',
				sectionId: ''
			},
			actor
		);
		await addPageComment(
			{
				pagePath: 'home',
				body: 'Yes, let us submit an edit proposal!',
				quoteText: '',
				parentId: annotation.id,
				sectionId: ''
			},
			admin
		);

		const threads = await getPageCommentThreads('home');
		expect(threads.length).toBe(1);
		expect(threads[0].root.quoteText).toBe('PostgreSQL + pgvector');
		expect(threads[0].replies.length).toBe(1);

		await toggleCommentResolved(annotation.id, true, admin);
		const resolvedThreads = await getPageCommentThreads('home');
		expect(resolvedThreads[0].root.isResolved).toBe(true);
		await removeComment(annotation.id, admin);

		const homeBefore = await getPageDetailByPath('home');
		const proposal = await submitEditProposal(
			{
				pagePath: 'home',
				title: homeBefore!.title,
				description: homeBefore!.description,
				icon: homeBefore!.icon,
				content: `${homeBefore!.content}\n\nApproved paragraph.`,
				tags: homeBefore!.tags,
				publishState: 'published',
				reason: 'Clarified PostgreSQL details'
			},
			actor
		);
		expect(proposal.status).toBe('pending');
		expect(await getPendingProposalCount()).toBe(1);

		const approved = await reviewEditProposal(
			{
				proposalId: proposal.id,
				decision: 'approve',
				reviewNote: 'Looks great!'
			},
			admin
		);
		expect(approved.status).toBe('approved');
		expect(await getPendingProposalCount()).toBe(0);

		const homeAfter = await getPageDetailByPath('home');
		expect(homeAfter?.content).toContain('Approved paragraph.');
		const historyProposals = await listWorkspaceProposals('default', 'approved');
		expect(historyProposals.length).toBe(1);
	});

	it('manages RBAC roles, path rules, user assignment, and read filtering', async () => {
		const roles = await listRolesWithUsage();
		expect(roles.some((r) => r.slug === 'admin')).toBe(true);
		expect(roles.some((r) => r.slug === 'viewer')).toBe(true);

		const custom = await createCustomRole({
			slug: 'docs-guest',
			name: 'Docs Guest',
			description: 'Cannot read architecture pages',
			permissions: ['pages:read', 'comments:read'],
			pageRules: [
				{ match: 'subtree', path: 'architecture', effect: 'deny', permissions: ['pages:read'] }
			]
		});
		expect(custom.slug).toBe('docs-guest');

		const updated = await updateRole({
			slug: 'docs-guest',
			name: 'Docs Guest Updated',
			description: 'Updated rule',
			permissions: ['pages:read', 'comments:read', 'approvals:submit'],
			pageRules: [
				{ match: 'subtree', path: 'architecture', effect: 'deny', permissions: ['pages:read'] }
			]
		});
		expect(updated.permissions).toContain('approvals:submit');

		const filteredTree = await getSidebarTree('default', updated);
		expect(filteredTree.some((node) => node.path === 'architecture')).toBe(false);
		expect(filteredTree.some((node) => node.path === 'guides')).toBe(true);

		const filteredSearch = await searchPages(
			{ query: 'PostgreSQL', tags: [], publishState: 'all', limit: 20 },
			'default',
			updated
		);
		expect(filteredSearch.some((r) => r.path === 'architecture/postgresql')).toBe(false);

		const bob = await loginUser({ email: 'bob@local.kb', password: 'password456' });
		const reassigned = await changeUserRole(bob.user.id, 'docs-guest');
		expect(reassigned.role).toBe('docs-guest');

		await expect(deleteCustomRole('admin')).rejects.toThrow(/cannot be deleted/i);
		await deleteCustomRole('docs-guest');

		const fallbackRole = await resolveRoleBySlug('nonexistent-role');
		expect(fallbackRole.slug).toBe('viewer');
	});

	it('issues expiring MCP tokens, enforces expiration/revocation/scopes/RBAC, and executes JSON-RPC tools', async () => {
		const alice = await loginUser({ email: 'alice@local.kb', password: 'password123' });
		const adminRole = await resolveRoleBySlug(alice.user.role);

		const readOnlyIssued = await createMcpToken(
			{
				name: 'Read-Only Agent',
				workspaceId: 'default',
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: alice.user.id, name: alice.user.name, role: alice.user.role, rbacRole: adminRole }
		);

		expect(readOnlyIssued.plaintextToken.startsWith('wkb_')).toBe(true);
		expect(readOnlyIssued.token.status).toBe('active');
		expect(JSON.stringify(readOnlyIssued.token)).not.toContain(readOnlyIssued.plaintextToken);
		expect(JSON.stringify(readOnlyIssued.token)).not.toContain('tokenHash');

		const listed = await listMcpTokens(alice.user.id, true);
		expect(listed.some((item) => item.id === readOnlyIssued.token.id)).toBe(true);
		expect(JSON.stringify(listed)).not.toContain(readOnlyIssued.plaintextToken);

		// Valid Bearer auth before expiry
		const authOk = await authenticateMcpBearerToken(`Bearer ${readOnlyIssued.plaintextToken}`);
		expect(authOk.ok).toBe(true);
		if (!authOk.ok) return;

		// Expired Bearer auth check (simulate 2 hours in future)
		const twoHoursLater = Date.now() + 2 * 60 * 60 * 1000;
		const authExpired = await authenticateMcpBearerToken(
			`Bearer ${readOnlyIssued.plaintextToken}`,
			twoHoursLater
		);
		expect(authExpired.ok).toBe(false);
		if (!authExpired.ok) {
			expect(authExpired.status).toBe(401);
			expect(authExpired.message).toMatch(/expired/i);
		}

		// JSON-RPC initialize & tools/list (read-only token should NOT see create_page)
		const initRes = await handleMcpRpcMessage(authOk.context, {
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {}
		});
		expect(initRes?.result).toMatchObject({
			serverInfo: { name: 'wiki-kb-local' },
			capabilities: { prompts: { listChanged: false } }
		});
		expect((initRes?.result as { instructions?: string })?.instructions).toContain('[[path/to/page]]');

		const promptsRes = await handleMcpRpcMessage(authOk.context, {
			jsonrpc: '2.0',
			id: 11,
			method: 'prompts/list'
		});
		expect(
			((promptsRes?.result as { prompts: { name: string }[] })?.prompts ?? []).some(
				(p) => p.name === 'write_wiki_page'
			)
		).toBe(true);

		const promptGetRes = await handleMcpRpcMessage(authOk.context, {
			jsonrpc: '2.0',
			id: 12,
			method: 'prompts/get',
			params: { name: 'write_wiki_page', arguments: { topic: 'Proxmox Backup' } }
		});
		expect(
			(promptGetRes?.result as { messages: { content: { text: string } }[] })?.messages[0]
				?.content.text
		).toContain('Proxmox Backup');

		const guideRes = await handleMcpRpcMessage(authOk.context, {
			jsonrpc: '2.0',
			id: 13,
			method: 'resources/read',
			params: { uri: 'wiki://_guide/agent-instructions' }
		});
		expect(
			(guideRes?.result as { contents: { text: string }[] })?.contents[0]?.text
		).toContain('Wiki KB MCP Authoring');

		const listToolsRes = await handleMcpRpcMessage(authOk.context, {
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/list'
		});
		const toolNames = (
			(listToolsRes?.result as { tools: { name: string }[] })?.tools ?? []
		).map((t) => t.name);
		expect(toolNames).toContain('get_agent_guide');
		expect(toolNames).toContain('list_pages');
		expect(toolNames).toContain('get_page');
		expect(toolNames).not.toContain('create_page');

		// Calling write tool with read-only token returns actionable isError
		const deniedWrite = await handleMcpRpcMessage(authOk.context, {
			jsonrpc: '2.0',
			id: 3,
			method: 'tools/call',
			params: { name: 'create_page', arguments: { title: 'Blocked', path: 'mcp/blocked' } }
		});
		expect((deniedWrite?.result as { isError?: boolean })?.isError).toBe(true);

		// Calling list_pages works
		const pagesCall = await handleMcpRpcMessage(authOk.context, {
			jsonrpc: '2.0',
			id: 4,
			method: 'tools/call',
			params: { name: 'list_pages', arguments: {} }
		});
		const pagesPayload = JSON.parse(
			((pagesCall?.result as { content: { text: string }[] }).content[0].text)
		) as { path: string }[];
		expect(pagesPayload.some((p) => p.path === 'home')).toBe(true);

		// Issue write-capable token with custom future expiration and create a page via MCP
		const customExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
		const rwIssued = await createMcpToken(
			{
				name: 'Full MCP Agent',
				workspaceId: 'default',
				scopes: ['mcp:read', 'mcp:write', 'pages:read', 'pages:write'],
				expirationPreset: 'custom',
				customExpiresAt: customExpiry
			},
			{ id: alice.user.id, name: alice.user.name, role: alice.user.role, rbacRole: adminRole }
		);
		expect(rwIssued.token.expiresAt).toBe(customExpiry);

		const rwAuth = await authenticateMcpBearerToken(`Bearer ${rwIssued.plaintextToken}`);
		expect(rwAuth.ok).toBe(true);
		if (!rwAuth.ok) return;

		const createdViaMcp = await handleMcpRpcMessage(rwAuth.context, {
			jsonrpc: '2.0',
			id: 5,
			method: 'tools/call',
			params: {
				name: 'create_page',
				arguments: {
					title: 'MCP Created Note',
					path: 'guides/mcp-created-note',
					content: '# Hello from MCP'
				}
			}
		});
		expect((createdViaMcp?.result as { isError?: boolean })?.isError).toBeUndefined();
		const fetchedPage = await getPageDetailByPath('guides/mcp-created-note', 'default');
		expect(fetchedPage?.title).toBe('MCP Created Note');

		// Revoke and verify auth fails immediately
		const revoked = await revokeMcpToken(readOnlyIssued.token.id, {
			id: alice.user.id,
			name: alice.user.name,
			role: alice.user.role,
			rbacRole: adminRole
		});
		expect(revoked.status).toBe('revoked');

		const authRevoked = await authenticateMcpBearerToken(`Bearer ${readOnlyIssued.plaintextToken}`);
		expect(authRevoked.ok).toBe(false);
		if (!authRevoked.ok) {
			expect(authRevoked.status).toBe(401);
			expect(authRevoked.message).toMatch(/revoked/i);
		}

		// Clean up created tokens and page
		await deleteMcpToken(readOnlyIssued.token.id, {
			id: alice.user.id,
			name: alice.user.name,
			role: alice.user.role,
			rbacRole: adminRole
		});
		await deleteMcpToken(rwIssued.token.id, {
			id: alice.user.id,
			name: alice.user.name,
			role: alice.user.role,
			rbacRole: adminRole
		});
		await deletePage('guides/mcp-created-note', 'default');
	});

	it('manages notes, daily notes, checklists, promotion to wiki pages, and Kanban extraction', async () => {
		const created = await createNote(
			{
				title: 'Release Checklist',
				content: '# Release\n- [ ] Verify PostgreSQL backup\n- [ ] Smoke test Kanban',
				tags: ['release', 'ops'],
				color: 'amber',
				isPinned: false,
				linkedPagePath: ''
			},
			{ id: 'user:tester', name: 'Tester' },
			'default'
		);
		expect(created.checklist.total).toBe(2);
		expect(created.checklist.completed).toBe(0);

		const toggled = await toggleNoteChecklistItem(created.id, 1, 'default');
		expect(toggled.checklist.completed).toBe(1);
		expect(toggled.content).toContain('- [x] Verify PostgreSQL backup');

		const pinned = await toggleNotePin(created.id, true, 'default');
		expect(pinned.isPinned).toBe(true);

		const dailyFirst = await openOrCreateDailyNote('2026-12-09', { id: 'user:tester', name: 'Tester' }, 'default');
		expect(dailyFirst.created).toBe(true);
		const dailySecond = await openOrCreateDailyNote('2026-12-09', { id: 'user:tester', name: 'Tester' }, 'default');
		expect(dailySecond.created).toBe(false);
		expect(dailySecond.note.id).toBe(dailyFirst.note.id);

		const promoted = await promoteNoteToWikiPage(
			{
				noteId: created.id,
				path: 'notes/release-checklist',
				title: 'Release Checklist Wiki',
				description: 'Promoted from note',
				publishState: 'published'
			},
			'default'
		);
		expect(promoted.page.path).toBe('notes/release-checklist');
		expect(promoted.note.linkedPagePath).toBe('notes/release-checklist');

		const boards = await listWorkspaceBoards('default');
		expect(boards.length).toBeGreaterThanOrEqual(1);
		const extractedTask = await extractNoteToKanbanTask(
			{
				noteId: created.id,
				boardId: boards[0].id,
				columnId: boards[0].columns[0].id,
				title: 'Smoke test Kanban',
				description: 'Extracted from release note',
				priority: 'high'
			},
			'Tester',
			'default'
		);
		expect(extractedTask.linkedNoteId).toBe(created.id);

		const archived = await toggleNoteArchive(created.id, true, 'default');
		expect(archived.isArchived).toBe(true);
		expect(archived.isPinned).toBe(false);

		const archivedList = await listWorkspaceNotes('default', { view: 'archived' });
		expect(archivedList.some((n) => n.id === created.id)).toBe(true);

		const updated = await updateNote(
			{
				id: created.id,
				title: 'Release Checklist Updated',
				content: created.content,
				tags: ['release'],
				color: 'emerald',
				linkedPagePath: 'notes/release-checklist'
			},
			'default'
		);
		expect(updated.title).toBe('Release Checklist Updated');

		const fetched = await getNoteDetail(created.id, 'default');
		expect(fetched?.color).toBe('emerald');

		// Cleanup
		await deleteTask(extractedTask.id, 'default');
		await deleteNote(created.id, 'default');
		await deleteNote(dailyFirst.note.id, 'default');
		await deletePage('notes/release-checklist', 'default');
	});

	it('manages multi-board Kanban CRUD, column migration, task reordering, embeds, unified search, and MCP tools', async () => {
		const board = await createBoard(
			{
				title: 'Engineering Sprint',
				description: 'Core wiki roadmap',
				icon: '🚀',
				columns: [
					{ id: 'todo', title: 'To Do', color: 'sky', wipLimit: 0, position: 0 },
					{ id: 'doing', title: 'Doing', color: 'amber', wipLimit: 2, position: 1 },
					{ id: 'done', title: 'Done', color: 'emerald', wipLimit: 0, position: 2 }
				]
			},
			'Tester',
			'default'
		);

		const t1 = await createTask(
			{
				boardId: board.id,
				columnId: 'todo',
				title: 'Build Desktop Packaging',
				description: 'Evaluate MyGo WebView compatibility',
				priority: 'high',
				dueDate: '2026-12-20',
				tags: ['desktop', 'mygo'],
				assigneeId: '',
				assigneeName: 'Alice',
				checklist: [{ id: 'c1', text: 'Verify DnD fallback', done: true }],
				linkedPagePath: 'home',
				linkedNoteId: ''
			},
			'Tester',
			'default'
		);

		const t2 = await createTask(
			{
				boardId: board.id,
				columnId: 'todo',
				title: 'Polish Note Editor',
				description: 'Add split preview and daily note shortcut',
				priority: 'medium',
				dueDate: '',
				tags: ['notes'],
				assigneeId: '',
				assigneeName: '',
				checklist: [],
				linkedPagePath: '',
				linkedNoteId: ''
			},
			'Tester',
			'default'
		);

		// Move t2 to Doing column at index 0
		const moved = await moveTask({ id: t2.id, targetColumnId: 'doing', targetIndex: 0 }, 'default');
		expect(moved.tasks.find((t) => t.id === t2.id)?.columnId).toBe('doing');
		expect(moved.tasks.find((t) => t.id === t1.id)?.position).toBe(1000);

		// Update task details
		const updatedTask = await updateTask(
			{
				id: t1.id,
				columnId: 'doing',
				title: 'Build Desktop Packaging v1',
				description: t1.description,
				priority: 'urgent',
				dueDate: t1.dueDate,
				tags: t1.tags,
				assigneeId: '',
				assigneeName: 'Alice',
				checklist: t1.checklist,
				linkedPagePath: 'home',
				linkedNoteId: ''
			},
			'default'
		);
		expect(updatedTask.priority).toBe('urgent');
		expect(updatedTask.columnId).toBe('doing');

		// Remove "doing" column and verify tasks migrate safely to first remaining column ("todo")
		const updatedBoard = await updateBoard(
			{
				id: board.id,
				title: 'Engineering Sprint',
				description: board.description,
				icon: '🚀',
				columns: [
					{ id: 'todo', title: 'To Do', color: 'sky', wipLimit: 0, position: 0 },
					{ id: 'done', title: 'Done', color: 'emerald', wipLimit: 0, position: 1 }
				]
			},
			'default'
		);
		expect(updatedBoard.columns.map((c) => c.id)).toEqual(['todo', 'done']);
		const boardDetail = await getBoardWithTasks(board.id, 'default');
		expect(boardDetail?.tasks.every((t) => t.columnId === 'todo')).toBe(true);

		// Verify Markdown ```kanban and ```note embed blocks survive HTML sanitization
		const noteEmbedId = '33333333-3333-4333-8333-333333333333';
		const renderedEmbed = renderMarkdownDocument(
			`\`\`\`kanban\n${board.id}\n\`\`\`\n\n\`\`\`note\n${noteEmbedId}\n\`\`\``
		);
		expect(renderedEmbed.html).toContain(`data-kanban-board-id="${board.id}"`);
		expect(renderedEmbed.html).toContain(`data-note-id="${noteEmbedId}"`);

		// Verify unified search finds tasks and notes alongside pages
		const quickNote = await createNote(
			{
				title: 'MyGo Packaging Notes',
				content: 'Notes about native WebView packaging',
				tags: ['desktop'],
				color: 'sky',
				isPinned: false,
				linkedPagePath: ''
			},
			{ id: 'user:tester', name: 'Tester' },
			'default'
		);

		const unified = await searchWorkspaceUnified(
			{ query: 'MyGo', scope: 'all', tags: [], publishState: 'all', limit: 20 },
			'default'
		);
		expect(unified.some((item) => item.kind === 'note' && item.id === quickNote.id)).toBe(true);
		expect(unified.some((item) => item.kind === 'task' && item.id === t1.id)).toBe(true);

		// Verify backup includes notes & kanban records
		const backup = await createWorkspaceBackup('default');
		expect(backup.formatVersion).toBe(3);
		expect(backup.notes.some((n) => n.id === quickNote.id)).toBe(true);
		expect(backup.kanbanBoards.some((b) => b.id === board.id)).toBe(true);
		expect(backup.kanbanTasks.some((t) => t.id === t1.id)).toBe(true);

		// Verify MCP tools for Notes & Kanban
		const mcpUser = await registerUser({
			email: 'mcp-notes-kanban@example.com',
			name: 'MCP Ops',
			password: 'password123'
		});
		const editorRole = await resolveRoleBySlug('editor');
		expect(editorRole?.permissions).toContain('notes:write');
		expect(editorRole?.permissions).toContain('tasks:write');

		const issued = await createMcpToken(
			{
				name: 'Notes & Kanban Agent',
				workspaceId: 'default',
				scopes: ['mcp:read', 'mcp:write', 'notes:read', 'notes:write', 'tasks:read', 'tasks:write'],
				expirationPreset: '24h',
				customExpiresAt: ''
			},
			{ id: mcpUser.user.id, name: mcpUser.user.name, role: 'editor', rbacRole: editorRole ?? undefined }
		);
		const auth = await authenticateMcpBearerToken(`Bearer ${issued.plaintextToken}`);
		expect(auth.ok).toBe(true);
		if (auth.ok) {
			const toolsList = await handleMcpRpcMessage(auth.context, {
				jsonrpc: '2.0',
				id: 101,
				method: 'tools/list'
			});
			const names = ((toolsList?.result as { tools: Array<{ name: string }> })?.tools ?? []).map(
				(t) => t.name
			);
			expect(names).toContain('create_note');
			expect(names).toContain('list_kanban_boards');
			expect(names).toContain('create_kanban_task');
			expect(names).toContain('move_kanban_task');

			const mcpNoteRes = await handleMcpRpcMessage(auth.context, {
				jsonrpc: '2.0',
				id: 102,
				method: 'tools/call',
				params: {
					name: 'create_note',
					arguments: { title: 'Agent Scratchpad', content: '- [ ] Check logs' }
				}
			});
			expect((mcpNoteRes?.result as { isError?: boolean })?.isError).toBeUndefined();

			const mcpTaskRes = await handleMcpRpcMessage(auth.context, {
				jsonrpc: '2.0',
				id: 103,
				method: 'tools/call',
				params: {
					name: 'create_kanban_task',
					arguments: {
						boardId: board.id,
						columnId: 'todo',
						title: 'Agent Task',
						priority: 'high'
					}
				}
			});
			expect((mcpTaskRes?.result as { isError?: boolean })?.isError).toBeUndefined();
		}

		// Clean up
		await deleteMcpToken(issued.token.id, {
			id: mcpUser.user.id,
			name: mcpUser.user.name,
			role: 'admin'
		});
		await deleteNote(quickNote.id, 'default');
		await deleteBoard(board.id, 'default');
	});
});
