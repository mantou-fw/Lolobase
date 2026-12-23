import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MCP_TOOLS } from '../mcp/tools.js';
import { handleMcpRpcMessage } from '../mcp/protocol.js';
import { buildWikiKbSkillMarkdown } from '../../domain/mcp/mcp-guide.js';
import { buildAssetResponseMetadata } from '../security/asset-response.js';
import { resolveUploadMime, saveUploadedAsset } from './asset.service.js';
import { findRoleBySlug, insertRole } from '../repositories/rbac.repo.js';
import { insertWorkspace } from '../repositories/workspace.repo.js';
import { insertPage } from '../repositories/page.repo.js';
import { insertPageVersion } from '../repositories/version.repo.js';
import { insertNote } from '../repositories/note.repo.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import { upsertWorkspaceMember } from '../repositories/membership.repo.js';
import { getPool } from '../db/client.js';
import {
	BOOTSTRAP_ADVISORY_LOCK_KEY,
	bootstrapDb,
	resetBootstrapState
} from '../db/bootstrap.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { getServerConfig, resolveDatabaseUrl } from '../config/env.js';
import { findProposalById } from '../repositories/approval.repo.js';
import { submitEditProposal, reviewEditProposal } from './approval.service.js';
import {
	addPageComment,
	removeComment,
	toggleCommentResolved
} from './comment.service.js';
import { buildKnowledgeGraph } from './graph.service.js';
import { createBoard, createTask, listWorkspaceBoards } from './kanban.service.js';
import { moveTaskPosition } from '../repositories/kanban.repo.js';
import { renderMarkdownDocument } from './markdown.service.js';
import {
	createMcpToken,
	authenticateMcpBearerToken
} from './mcp-token.service.js';
import {
	getHomePageDetail,
	getPageDetailByPath,
	getSidebarTree,
	listPageSummaries,
	togglePageLocked,
	updatePage
} from './page.service.js';
import { searchPages } from './search.service.js';
import {
	listPagesByTags,
	listTagsWithCounts
} from './tag.service.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('QA batch A: service hardening', () => {
	const accessWorkspace = 'qa-access';
	const roleWorkspace = 'qa-role-ws';
	let accessWorkspaceId = '';
	let viewerUser: Awaited<ReturnType<typeof signupNativeUser>>;
	let restrictedUser: Awaited<ReturnType<typeof signupNativeUser>>;
	let commentUserA: Awaited<ReturnType<typeof signupNativeUser>>;
	let commentUserB: Awaited<ReturnType<typeof signupNativeUser>>;

	beforeAll(async () => {
		await resetTestDatabase();
		const created = await insertWorkspace({
			slug: accessWorkspace,
			name: 'QA Access Workspace',
			description: '',
			icon: '??',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		accessWorkspaceId = created.id;
		await insertWorkspace({
			slug: roleWorkspace,
			name: 'QA Role Workspace',
			description: '',
			icon: '??',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		await insertRole({
			slug: 'restricted-reader',
			name: 'Restricted Reader',
			description: 'Cannot read secret subtree',
			permissions: ['pages:read', 'mcp:use'],
			pageRules: [
				{
					match: 'subtree',
					path: 'secret',
					effect: 'deny',
					permissions: ['pages:read']
				}
			],
			isSystem: false,
			workspaceSlug: accessWorkspace,
			now: new Date().toISOString()
		});

		const now = new Date().toISOString();
		await insertPage({
			workspaceId: accessWorkspace,
			path: 'public-doc',
			title: 'Public Doc',
			description: 'Visible to viewers',
			icon: '',
			content: 'Public content links [[private-doc]] and [[secret/hidden]].',
			tags: ['shared-tag'],
			publishState: 'published',
			outboundTargets: ['private-doc', 'secret/hidden'],
			now
		});
		await insertPage({
			workspaceId: accessWorkspace,
			path: 'private-doc',
			title: 'Private Doc',
			description: 'Private management-only page',
			icon: '',
			content: 'ZZPRIVATEONLYNEEDLE [[public-doc]]',
			tags: ['shared-tag', 'privonly-tag'],
			publishState: 'published',
			outboundTargets: ['public-doc'],
			now,
			visibility: 'private'
		});
		await insertPage({
			workspaceId: accessWorkspace,
			path: 'secret/hidden',
			title: 'Secret Hidden',
			description: 'Denied by page rule',
			icon: '',
			content: 'SECRET-CONTENT-MUST-NOT-LEAK',
			tags: ['shared-tag', 'secret-tag'],
			publishState: 'published',
			outboundTargets: [],
			now
		});
		await insertPage({
			workspaceId: accessWorkspace,
			path: 'secret/deep',
			title: 'Secret Deep',
			description: 'Denied child page',
			icon: '',
			content: 'Deep secret',
			tags: ['secret-tag'],
			publishState: 'published',
			outboundTargets: [],
			now
		});

		viewerUser = await signupNativeUser({
			email: 'hardening-viewer@local.kb',
			name: 'Hardening Viewer',
			password: 'password123',
			role: 'viewer',
			avatarColor: '#6366f1'
		});
		await upsertWorkspaceMember({
			workspaceId: accessWorkspaceId,
			userId: viewerUser.user.id,
			roleSlug: 'viewer'
		});
		restrictedUser = await signupNativeUser({
			email: 'hardening-restricted@local.kb',
			name: 'Hardening Restricted',
			password: 'password123',
			role: 'editor',
			avatarColor: '#0ea5e9'
		});
		await upsertWorkspaceMember({
			workspaceId: accessWorkspaceId,
			userId: restrictedUser.user.id,
			roleSlug: 'restricted-reader'
		});
		commentUserA = await signupNativeUser({
			email: 'comment-author-a@local.kb',
			name: 'Comment Author A',
			password: 'password123',
			role: 'editor',
			avatarColor: '#10b981'
		});
		commentUserB = await signupNativeUser({
			email: 'comment-author-b@local.kb',
			name: 'Comment Author B',
			password: 'password123',
			role: 'editor',
			avatarColor: '#f59e0b'
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('L-05: fails fast in production when DATABASE_URL is absent, enforces pool min 2, allows development fallback', async () => {
		expect(() => resolveDatabaseUrl('', '', 'production')).toThrow(/DATABASE_URL is required in production/);
		expect(resolveDatabaseUrl('', '', 'development')).toContain('postgres://');
		expect(resolveDatabaseUrl('postgres://user:pass@db:5432/prod_app', '', 'production')).toBe(
			'postgres://user:pass@db:5432/prod_app'
		);
		const envSource = await (
			await import('node:fs/promises')
		).readFile(path.resolve('src/env.ts'), 'utf8');
		expect(envSource).toMatch(/DATABASE_URL:\s*\{[\s\S]*?optionalString\(''\)/);

		const previousPoolMax = process.env.PG_POOL_MAX;
		process.env.PG_POOL_MAX = '1';
		try {
			expect(() => getServerConfig()).toThrow(/PG_POOL_MAX must be at least 2/);
		} finally {
			if (previousPoolMax === undefined) delete process.env.PG_POOL_MAX;
			else process.env.PG_POOL_MAX = previousPoolMax;
		}
	});

	it('M-10: renders only UUID embeds, strips legacy prefixes, and removes legacy ID examples', () => {
		const id = '44444444-4444-4444-8444-444444444444';
		const rendered = renderMarkdownDocument(
			[
				`\`\`\`kanban\nkanban_board:${id}\n\`\`\``,
				`\`\`\`note\nnote:${id}\n\`\`\``,
				`\`\`\`excalidraw\ndrawing:${id}\n\`\`\``
			].join('\n\n')
		);
		expect(rendered.html).toContain(`data-kanban-board-id="${id}"`);
		expect(rendered.html).toContain(`data-note-id="${id}"`);
		expect(rendered.html).toContain(`data-drawing-id="${id}"`);
		expect(rendered.html).not.toContain('kanban_board:');
		expect(rendered.html).not.toContain('note:');
		expect(rendered.html).not.toContain('drawing:');

		const invalid = renderMarkdownDocument(
			'```kanban\nkanban_board:not-a-uuid\n```\n\n```note\nnote:demo123\n```'
		);
		expect(invalid.html).not.toContain('data-kanban-board-id');
		expect(invalid.html).not.toContain('data-note-id');

		const toolSchemaText = JSON.stringify(MCP_TOOLS.map((tool) => tool.inputSchema));
		expect(toolSchemaText).not.toMatch(/note:|kanban_board:/);
		const guide = buildWikiKbSkillMarkdown();
		expect(guide).not.toMatch(/kanban_board:|note:\.\.\.|drawing:paste/);
	});

	it('H-03/H-04: enforces private visibility and pageRules across list, direct, tags, graph, search, and MCP', async () => {
		const viewerRole = (await findRoleBySlug('viewer', accessWorkspace))!;
		const adminRole = (await findRoleBySlug('admin', accessWorkspace))!;
		const restrictedRole = (await findRoleBySlug('restricted-reader', accessWorkspace))!;

		expect((await getPageDetailByPath('private-doc', accessWorkspace, viewerRole))).toBeNull();
		expect((await getPageDetailByPath('private-doc', accessWorkspace, adminRole))?.title).toBe(
			'Private Doc'
		);
		expect((await getPageDetailByPath('secret/hidden', accessWorkspace, restrictedRole))).toBeNull();
		expect((await getPageDetailByPath('secret/hidden', accessWorkspace, viewerRole))?.title).toBe(
			'Secret Hidden'
		);

		const viewerSummaries = await listPageSummaries(accessWorkspace, viewerRole);
		expect(viewerSummaries.map((page) => page.path)).not.toContain('private-doc');
		expect(viewerSummaries.map((page) => page.path)).toContain('public-doc');
		const restrictedSummaries = await listPageSummaries(accessWorkspace, restrictedRole);
		expect(restrictedSummaries.some((page) => page.path.startsWith('secret/'))).toBe(false);
		expect(restrictedSummaries.some((page) => page.path === 'public-doc')).toBe(true);
		const restrictedTree = await getSidebarTree(accessWorkspace, restrictedRole);
		expect(restrictedTree.some((node) => node.path.startsWith('secret'))).toBe(false);

		const publicAsViewer = await getPageDetailByPath('public-doc', accessWorkspace, viewerRole);
		expect(publicAsViewer?.outboundLinks.map((item) => item.path)).not.toContain('private-doc');
		const publicAsAdmin = await getPageDetailByPath('public-doc', accessWorkspace, adminRole);
		expect(publicAsAdmin?.outboundLinks.map((item) => item.path)).toContain('private-doc');

		const viewerTags = await listTagsWithCounts(accessWorkspace, viewerRole);
		expect(viewerTags.some((tag) => tag.tag === 'privonly-tag')).toBe(false);
		expect(viewerTags.find((tag) => tag.tag === 'shared-tag')?.count).toBe(2);
		const adminTags = await listTagsWithCounts(accessWorkspace, adminRole);
		expect(adminTags.some((tag) => tag.tag === 'privonly-tag')).toBe(true);
		expect(adminTags.find((tag) => tag.tag === 'shared-tag')?.count).toBe(3);
		expect(
			(await listPagesByTags(['privonly-tag'], accessWorkspace, viewerRole)).length
		).toBe(0);
		expect(
			(await listPagesByTags(['privonly-tag'], accessWorkspace, adminRole)).map((p) => p.path)
		).toContain('private-doc');

		const viewerGraph = await buildKnowledgeGraph(accessWorkspace, viewerRole);
		expect(viewerGraph.nodes.map((node) => node.path)).not.toContain('private-doc');
		expect(viewerGraph.edges.some((edge) => edge.targetPath === 'private-doc')).toBe(false);
		const restrictedGraph = await buildKnowledgeGraph(accessWorkspace, restrictedRole);
		expect(restrictedGraph.nodes.some((node) => node.path.startsWith('secret/'))).toBe(false);
		expect(restrictedGraph.edges.some((edge) => edge.targetPath.startsWith('secret/'))).toBe(false);
		const adminGraph = await buildKnowledgeGraph(accessWorkspace, adminRole);
		expect(adminGraph.nodes.map((node) => node.path)).toContain('private-doc');

		const viewerSearch = await searchPages(
			{ query: 'ZZPRIVATEONLYNEEDLE', tags: [], publishState: 'all', limit: 10 },
			accessWorkspace,
			viewerRole
		);
		expect(viewerSearch.some((item) => item.path === 'private-doc')).toBe(false);
		const adminSearch = await searchPages(
			{ query: 'ZZPRIVATEONLYNEEDLE', tags: [], publishState: 'all', limit: 10 },
			accessWorkspace,
			adminRole
		);
		expect(adminSearch.map((item) => item.path)).toContain('private-doc');

		const viewerHome = await getHomePageDetail(accessWorkspace, viewerRole);
		expect(viewerHome.page).toBeNull(); // no home page exists in this workspace

		// MCP viewer token: list_pages hides private; get_page refuses private.
		const viewerToken = await createMcpToken(
			{
				name: 'Hardening Viewer Agent',
				workspaceId: accessWorkspace,
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: viewerUser.user.id, name: viewerUser.user.name, role: 'viewer' }
		);
		const viewerAuth = await authenticateMcpBearerToken(`Bearer ${viewerToken.plaintextToken}`);
		expect(viewerAuth.ok).toBe(true);
		if (viewerAuth.ok) {
			const listCall = await handleMcpRpcMessage(viewerAuth.context, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name: 'list_pages', arguments: {} }
			});
			const listed = JSON.parse(
				(listCall?.result as { content: { text: string }[] }).content[0].text
			) as Array<{ path: string }>;
			expect(listed.map((item) => item.path)).not.toContain('private-doc');
			expect(listed.map((item) => item.path)).toContain('public-doc');
			const getPrivate = await handleMcpRpcMessage(viewerAuth.context, {
				jsonrpc: '2.0',
				id: 2,
				method: 'tools/call',
				params: { name: 'get_page', arguments: { path: 'private-doc' } }
			});
			expect((getPrivate?.result as { isError?: boolean })?.isError).toBe(true);
			expect(JSON.stringify(getPrivate)).not.toContain('ZZPRIVATEONLYNEEDLE');
		}

		// MCP restricted token: pageRules deny secret subtree.
		const restrictedToken = await createMcpToken(
			{
				name: 'Hardening Restricted Agent',
				workspaceId: accessWorkspace,
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: restrictedUser.user.id, name: restrictedUser.user.name, role: 'restricted-reader' }
		);
		const restrictedAuth = await authenticateMcpBearerToken(
			`Bearer ${restrictedToken.plaintextToken}`
		);
		expect(restrictedAuth.ok).toBe(true);
		if (restrictedAuth.ok) {
			const listCall = await handleMcpRpcMessage(restrictedAuth.context, {
				jsonrpc: '2.0',
				id: 3,
				method: 'tools/call',
				params: { name: 'list_pages', arguments: {} }
			});
			const listed = JSON.parse(
				(listCall?.result as { content: { text: string }[] }).content[0].text
			) as Array<{ path: string }>;
			expect(listed.some((item) => item.path.startsWith('secret/'))).toBe(false);
			const getSecret = await handleMcpRpcMessage(restrictedAuth.context, {
				jsonrpc: '2.0',
				id: 4,
				method: 'tools/call',
				params: { name: 'get_page', arguments: { path: 'secret/hidden' } }
			});
			expect((getSecret?.result as { isError?: boolean })?.isError).toBe(true);
		}
	});

	it('H-05: rejects SVG and spoofed MIME uploads and emits hardened asset headers', async () => {
		expect(() =>
			resolveUploadMime('image/svg+xml', 'evil.svg', Buffer.from('<svg></svg>'))
		).toThrow(/SVG uploads are not allowed/);
		expect(() =>
			resolveUploadMime('image/png', 'spoof.png', Buffer.from('<svg onload="alert(1)">'))
		).toThrow(/SVG uploads are not allowed/);
		expect(() =>
			resolveUploadMime('image/png', 'spoof.png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))
		).toThrow(/SVG uploads are not allowed/);

		const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
		expect(resolveUploadMime('image/png', 'safe.png', pngBytes)).toBe('image/png');
		expect(resolveUploadMime('application/octet-stream', 'safe.png', pngBytes)).toBe('image/png');
		expect(() => resolveUploadMime('image/jpeg', 'wrong.jpg', pngBytes)).toThrow(
			/does not match/
		);
		expect(resolveUploadMime('text/plain', 'notes.txt', Buffer.from('hello world'))).toBe(
			'text/plain'
		);

		const svgHeaders = buildAssetResponseMetadata('legacy.svg', 'image/svg+xml');
		expect(svgHeaders.contentType).toBe('application/octet-stream');
		expect(svgHeaders.headers['Content-Type']).toBe('application/octet-stream');
		expect(svgHeaders.headers['Content-Security-Policy']).toBe("default-src 'none'; sandbox");
		expect(svgHeaders.headers['X-Content-Type-Options']).toBe('nosniff');
		expect(svgHeaders.headers['Content-Disposition']).toMatch(/^attachment;/);

		const pngHeaders = buildAssetResponseMetadata('safe.png', 'image/png');
		expect(pngHeaders.headers['Content-Type']).toBe('image/png');
		expect(pngHeaders.headers['Content-Disposition']).toMatch(/^inline;/);

		const tempDir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-assets-'));
		const previousAssetsDir = process.env.WIKI_ASSETS_DIR;
		process.env.WIKI_ASSETS_DIR = tempDir;
		try {
			const file = new File(
				['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
				'evil.svg',
				{ type: 'image/svg+xml' }
			);
			await expect(saveUploadedAsset(file, 'default')).rejects.toThrow(
				/SVG uploads are not allowed/
			);
		} finally {
			if (previousAssetsDir === undefined) delete process.env.WIKI_ASSETS_DIR;
			else process.env.WIKI_ASSETS_DIR = previousAssetsDir;
			await rm(tempDir, { recursive: true, force: true });
		}
	});

	it('M-01: serializes concurrent moves into the same column gap without duplicate positions', async () => {
		const board = await createBoard(
			{
				title: 'Concurrency Board',
				description: '',
				icon: '??',
				columns: [
					{ id: 'todo', title: 'Todo', color: 'sky', wipLimit: 0, position: 0 },
					{ id: 'doing', title: 'Doing', color: 'amber', wipLimit: 0, position: 1 }
				]
			},
			'Tester',
			'default'
		);
		const task = (title: string, columnId: string) =>
			createTask(
				{
					boardId: board.id,
					columnId,
					title,
					description: '',
					priority: 'medium',
					dueDate: '',
					tags: [],
					assigneeId: '',
					assigneeName: '',
					checklist: [],
					linkedPagePath: '',
					linkedNoteId: ''
				},
				'Tester',
				'default'
			);
		await task('Todo A', 'todo');
		await task('Todo B', 'todo');
		const moverA = await task('Mover A', 'doing');
		const moverB = await task('Mover B', 'doing');

		const now = new Date().toISOString();
		await Promise.all([
			moveTaskPosition({
				taskId: moverA.id,
				targetColumnId: 'todo',
				targetIndex: 1,
				now,
				workspaceId: 'default'
			}),
			moveTaskPosition({
				taskId: moverB.id,
				targetColumnId: 'todo',
				targetIndex: 1,
				now,
				workspaceId: 'default'
			})
		]);

		const rows = await getPool().query<{ id: string; position: string }>(
			`SELECT t.id, t.position::text AS position
			 FROM kanban_tasks t
			 JOIN kanban_columns c ON c.id = t.column_id
			 WHERE t.board_id = $1 AND c.key = 'todo' ORDER BY t.position, t.id`,
			[board.id]
		);
		expect(rows.rows).toHaveLength(4);
		expect(new Set(rows.rows.map((row) => row.position)).size).toBe(4);
	});

	it('M-01: concurrent createTask calls allocate unique positions via board lock', async () => {
		const board = await createBoard(
			{
				title: 'Concurrent Create Board',
				description: '',
				icon: '??',
				columns: [
					{ id: 'todo', title: 'Todo', color: 'sky', wipLimit: 0, position: 0 },
					{ id: 'doing', title: 'Doing', color: 'amber', wipLimit: 0, position: 1 }
				]
			},
			'Tester',
			'default'
		);
		const tasks = await Promise.all(
			Array.from({ length: 5 }, (_, index) =>
				createTask(
					{
						boardId: board.id,
						columnId: 'todo',
						title: `Concurrent Task ${index + 1}`,
						description: '',
						priority: 'medium',
						dueDate: '',
						tags: [],
						assigneeId: '',
						assigneeName: '',
						checklist: [],
						linkedPagePath: '',
						linkedNoteId: ''
					},
					'Tester',
					'default'
				)
			)
		);
		expect(new Set(tasks.map((task) => task.id)).size).toBe(5);
		expect(new Set(tasks.map((task) => task.position)).size).toBe(5);
		const rows = await getPool().query<{ position: string }>(
			`SELECT t.position::text AS position
			 FROM kanban_tasks t JOIN kanban_columns c ON c.id = t.column_id
			 WHERE t.board_id = $1 AND c.key = 'todo'`,
			[board.id]
		);
		expect(rows.rows).toHaveLength(5);
		expect(new Set(rows.rows.map((row) => row.position)).size).toBe(5);
	});

	it('M-02: rename reconnect logic is covered by page repo spec and L-04 rejects cross-workspace versions', async () => {
		const defaultHome = await getPageDetailByPath('home', 'default');
		expect(defaultHome).not.toBeNull();
		await expect(
			insertPageVersion({
				workspaceId: accessWorkspace,
				pageId: defaultHome!.id,
				versionNumber: 99,
				action: 'updated',
				path: 'home',
				title: 'Hijack',
				description: '',
				content: '',
				tags: [],
				reason: 'must fail',
				createdAt: new Date().toISOString()
			})
		).rejects.toThrow(/Page not found in workspace/);
	});

	it('L-08/L-09/L-02: enforces daily-note uniqueness, per-workspace role slugs, and new indexes', async () => {
		const date = '2099-01-02';
		const actor = { id: 'legacy-local', name: 'Tester' };
		const noteBase = {
			workspaceId: 'default',
			title: 'Daily',
			content: 'Daily body',
			tags: ['daily'],
			color: 'sky' as const,
			isPinned: false,
			isArchived: false,
			isDaily: true,
			dailyDate: date,
			linkedPagePath: '',
			authorId: actor.id,
			authorName: actor.name,
			now: new Date().toISOString()
		};
		await insertNote(noteBase);
		await expect(insertNote(noteBase)).rejects.toThrow();

		const roleA = await insertRole({
			slug: 'same-custom-slug',
			name: 'Same A',
			description: '',
			permissions: ['pages:read'],
			pageRules: [],
			isSystem: false,
			workspaceSlug: accessWorkspace,
			now: new Date().toISOString()
		});
		const roleB = await insertRole({
			slug: 'same-custom-slug',
			name: 'Same B',
			description: '',
			permissions: ['pages:read'],
			pageRules: [],
			isSystem: false,
			workspaceSlug: roleWorkspace,
			now: new Date().toISOString()
		});
		expect(roleA.id).not.toBe(roleB.id);
		expect((await findRoleBySlug('same-custom-slug', accessWorkspace))?.id).toBe(roleA.id);
		expect((await findRoleBySlug('same-custom-slug', roleWorkspace))?.id).toBe(roleB.id);

		const indexes = await getPool().query<{ indexname: string; indexdef: string }>(
			`SELECT indexname, indexdef FROM pg_indexes
			 WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
			[
				[
					'pages_slug_trgm_gin_idx',
					'notes_workspace_daily_date_unique',
					'kanban_tasks_column_position_unique',
					'roles_workspace_slug_unique'
				]
			]
		);
		const indexNames = new Set(indexes.rows.map((row) => row.indexname));
		expect(indexNames.has('pages_slug_trgm_gin_idx')).toBe(true);
		expect(indexNames.has('notes_workspace_daily_date_unique')).toBe(true);
		expect(indexNames.has('kanban_tasks_column_position_unique')).toBe(true);
		expect(indexNames.has('roles_workspace_slug_unique')).toBe(true);
		expect(
			indexes.rows.find((row) => row.indexname === 'pages_slug_trgm_gin_idx')?.indexdef
		).toMatch(/gin_trgm_ops/);
	});

	it('M-06: rerunning seed/bootstrap does not resurrect deleted starter pages, tags, or links', async () => {
		const pool = getPool();
		const pages = await pool.query<{ id: string }>(
			`SELECT p.id FROM pages p JOIN workspaces w ON w.id = p.workspace_id
			 WHERE w.slug = 'default' ORDER BY p.slug LIMIT 2`
		);
		expect(pages.rows).toHaveLength(2);
		const keepPageId = pages.rows[0]!.id;
		const deletePageId = pages.rows[1]!.id;

		await pool.query('DELETE FROM page_tags WHERE page_id = $1', [keepPageId]);
		await pool.query('DELETE FROM page_links WHERE source_page_id = $1', [keepPageId]);
		await pool.query('DELETE FROM pages WHERE id = $1', [deletePageId]);

		const countRows = async () => {
			const result = await pool.query<{ pages: number; page_tags: number; page_links: number }>(
				`SELECT
					(SELECT count(*)::int FROM pages p JOIN workspaces w ON w.id = p.workspace_id WHERE w.slug = 'default') AS pages,
					(SELECT count(*)::int FROM page_tags pt JOIN workspaces w ON w.id = pt.workspace_id WHERE w.slug = 'default') AS page_tags,
					(SELECT count(*)::int FROM page_links pl JOIN workspaces w ON w.id = pl.workspace_id WHERE w.slug = 'default') AS page_links`
			);
			return result.rows[0]!;
		};
		const before = await countRows();
		resetBootstrapState();
		await bootstrapDb();
		const after = await countRows();
		expect(after).toEqual(before);
		expect(
			(await pool.query('SELECT 1 FROM pages WHERE id = $1', [deletePageId])).rows
		).toHaveLength(0);
		expect(
			(await pool.query('SELECT 1 FROM page_tags WHERE page_id = $1', [keepPageId])).rows
		).toHaveLength(0);
	});

	it('M-07: restricts deleting and resolving comments to authors or moderators', async () => {
		const editorRole = (await findRoleBySlug('editor', 'default'))!;
		const reviewerRole = (await findRoleBySlug('reviewer', 'default'))!;
		const authorA = { id: commentUserA.user.id, name: commentUserA.user.name, role: 'editor', rbacRole: editorRole };
		const authorB = { id: commentUserB.user.id, name: commentUserB.user.name, role: 'editor', rbacRole: editorRole };
		const moderator = { id: commentUserB.user.id, name: commentUserB.user.name, role: 'reviewer', rbacRole: reviewerRole };

		const ownComment = await addPageComment(
			{ pagePath: 'home', body: 'Own comment', quoteText: '', parentId: '', sectionId: '' },
			authorA,
			'default'
		);
		expect(ownComment.authorId).toBe(commentUserA.user.id);
		await expect(removeComment(ownComment.id, authorB, 'default')).rejects.toThrow(/author or a moderator/i);
		await expect(toggleCommentResolved(ownComment.id, true, authorB, 'default')).rejects.toThrow(
			/author or a moderator/i
		);
		expect((await toggleCommentResolved(ownComment.id, true, authorA, 'default')).isResolved).toBe(true);
		await removeComment(ownComment.id, authorA, 'default');

		const orphanAuthorComment = await addPageComment(
			{ pagePath: 'home', body: 'No user author', quoteText: '', parentId: '', sectionId: '' },
			{ id: 'legacy-local-user', name: 'Local', role: 'editor', rbacRole: editorRole },
			'default'
		);
		expect(orphanAuthorComment.authorId).toBe('');
		await expect(removeComment(orphanAuthorComment.id, authorA, 'default')).rejects.toThrow(
			/author or a moderator/i
		);
		await expect(
			toggleCommentResolved(orphanAuthorComment.id, true, authorB, 'default')
		).rejects.toThrow(/author or a moderator/i);
		expect((await toggleCommentResolved(orphanAuthorComment.id, true, moderator, 'default')).isResolved).toBe(
			true
		);
		await removeComment(orphanAuthorComment.id, moderator, 'default');

		const moderatorTarget = await addPageComment(
			{ pagePath: 'home', body: 'Moderated comment', quoteText: '', parentId: '', sectionId: '' },
			authorA,
			'default'
		);
		expect((await toggleCommentResolved(moderatorTarget.id, true, moderator, 'default')).isResolved).toBe(
			true
		);
		await removeComment(moderatorTarget.id, moderator, 'default');
	});

	it('M-08: makes approval review atomic against concurrent review and rolls back on page failure', async () => {
		const homeBefore = await getPageDetailByPath('home', 'default');
		expect(homeBefore).not.toBeNull();
		const actor = { id: 'user:proposer', name: 'Proposer', role: 'editor' };
		const reviewer = { id: 'user:reviewer', name: 'Reviewer', role: 'admin' };
		const proposal = await submitEditProposal(
			{
				pagePath: 'home',
				title: homeBefore!.title,
				description: homeBefore!.description,
				icon: homeBefore!.icon,
				content: `${homeBefore!.content}\n\nCONCURRENT_APPROVAL_MARKER`,
				tags: homeBefore!.tags,
				publishState: 'published',
				reason: 'Concurrent approval test'
			},
			actor,
			'default'
		);
		const settled = await Promise.allSettled([
			reviewEditProposal(
				{ proposalId: proposal.id, decision: 'approve', reviewNote: 'First' },
				reviewer,
				'default'
			),
			reviewEditProposal(
				{ proposalId: proposal.id, decision: 'approve', reviewNote: 'Second' },
				reviewer,
				'default'
			)
		]);
		expect(settled.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
		expect(settled.filter((item) => item.status === 'rejected')).toHaveLength(1);
		expect((await findProposalById(proposal.id, 'default'))?.status).toBe('approved');

		const homeAfter = await getPageDetailByPath('home', 'default');
		expect(homeAfter?.content).toContain('CONCURRENT_APPROVAL_MARKER');
		expect(homeAfter?.versionCount).toBe(homeBefore!.versionCount + 1);

		const rollbackProposal = await submitEditProposal(
			{
				pagePath: 'home',
				title: homeAfter!.title,
				description: homeAfter!.description,
				icon: homeAfter!.icon,
				content: `${homeAfter!.content}\n\nLOCKED_APPROVAL_MUST_ROLLBACK`,
				tags: homeAfter!.tags,
				publishState: 'published',
				reason: 'Rollback test'
			},
			actor,
			'default'
		);
		await togglePageLocked('home', true, 'default');
		try {
			await expect(
				reviewEditProposal(
					{ proposalId: rollbackProposal.id, decision: 'approve', reviewNote: 'Fail' },
					reviewer,
					'default'
				)
			).rejects.toThrow(/locked/i);
			expect((await findProposalById(rollbackProposal.id, 'default'))?.status).toBe('pending');
			const afterFailure = await getPageDetailByPath('home', 'default');
			expect(afterFailure?.versionCount).toBe(homeAfter!.versionCount);
			expect(afterFailure?.content).not.toContain('LOCKED_APPROVAL_MUST_ROLLBACK');
		} finally {
			await togglePageLocked('home', false, 'default');
		}
	});

	it('M-08: rejects stale approval proposals whose baseVersionNumber no longer matches the page', async () => {
		const homeBefore = await getPageDetailByPath('home', 'default');
		expect(homeBefore).not.toBeNull();
		const actor = { id: 'user:proposer', name: 'Proposer', role: 'editor' };
		const reviewer = { id: 'user:reviewer', name: 'Reviewer', role: 'admin' };
		const staleProposal = await submitEditProposal(
			{
				pagePath: 'home',
				title: homeBefore!.title,
				description: homeBefore!.description,
				icon: homeBefore!.icon,
				content: `${homeBefore!.content}\n\nSTALE_PROPOSAL_MARKER`,
				tags: homeBefore!.tags,
				publishState: 'published',
				reason: 'Stale test'
			},
			actor,
			'default'
		);
		// Edit the page after submission so the proposal base version is outdated.
		await updatePage(
			{
				currentPath: 'home',
				path: 'home',
				title: homeBefore!.title,
				description: homeBefore!.description,
				icon: homeBefore!.icon,
				content: `${homeBefore!.content}\n\nNEWER_PAGE_CONTENT`,
				tags: homeBefore!.tags,
				publishState: 'published',
				reason: 'Concurrent edit'
			},
			'default'
		);
		await expect(
			reviewEditProposal(
				{ proposalId: staleProposal.id, decision: 'approve', reviewNote: 'Should conflict' },
				reviewer,
				'default'
			)
		).rejects.toThrow(/stale|version/i);
		expect((await findProposalById(staleProposal.id, 'default'))?.status).toBe('pending');
		const homeAfter = await getPageDetailByPath('home', 'default');
		expect(homeAfter?.content).toContain('NEWER_PAGE_CONTENT');
		expect(homeAfter?.content).not.toContain('STALE_PROPOSAL_MARKER');
	});

	it('M-09: holds a PostgreSQL advisory lock around cross-process bootstrap migrate/seed', async () => {
		const externalPool = new Pool({ connectionString: process.env.DATABASE_URL });
		const lockClient = await externalPool.connect();
		try {
			await lockClient.query('SELECT pg_advisory_lock($1::bigint)', [
				BOOTSTRAP_ADVISORY_LOCK_KEY
			]);
			resetBootstrapState();
			let settled = false;
			const bootstrapPromise = bootstrapDb().then((result) => {
				settled = true;
				return result;
			});
			await new Promise((resolve) => setTimeout(resolve, 250));
			expect(settled).toBe(false);
			await lockClient.query('SELECT pg_advisory_unlock($1::bigint)', [
				BOOTSTRAP_ADVISORY_LOCK_KEY
			]);
			await bootstrapPromise;
			expect(settled).toBe(true);
		} finally {
			lockClient.release();
			await externalPool.end();
		}
	});
});
