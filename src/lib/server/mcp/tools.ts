import { AGENT_API_ENDPOINTS, buildWikiKbSkillMarkdown, type AgentApiEndpoint } from '../../domain/mcp/mcp-guide.js';
import {
	createTaskSchema,
	moveTaskSchema,
	updateTaskSchema
} from '../../domain/kanban/kanban.schema.js';
import { createNoteSchema, updateNoteSchema } from '../../domain/note/note.schema.js';
import type { TreeNode } from '../../domain/page/page.types.js';
import { normalizePagePath } from '../../domain/page/page-path.js';
import { createPageSchema, pagePathSchema, searchPagesSchema } from '../../domain/page/page.schema.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import { mcpReader } from '../../domain/page/page-access.js';
import { submitEditProposal } from '../services/approval.service.js';
import { addPageComment, getPageCommentThreads } from '../services/comment.service.js';
import { buildKnowledgeGraph } from '../services/graph.service.js';
import {
	createTask,
	deleteTask,
	getBoardWithTasks,
	listWorkspaceBoards,
	moveTask,
	updateTask
} from '../services/kanban.service.js';
import {
	createNote,
	deleteNote,
	getNoteDetail,
	listWorkspaceNotes,
	updateNote
} from '../services/note.service.js';
import {
	createPage,
	getPageDetailByPath,
	getSidebarTree,
	listPageSummaries,
	updatePage
} from '../services/page.service.js';
import { getPublicWorkspaceDocsManifest } from '../services/docs-manifest.service.js';
import { getPublicPages } from '../services/public-docs.service.js';
import { parseOpenApiDocument } from '../services/openapi.service.js';
import { searchPages } from '../services/search.service.js';
import { listTagsWithCounts } from '../services/tag.service.js';
import type { AuthenticatedMcpContext } from '../services/mcp-token.service.js';
import { McpToolError, type RegisteredMcpTool } from './context.js';

function readerFor(ctx: AuthenticatedMcpContext) {
	return mcpReader(ctx.role, ctx.token.scopes, {
		workspaceSlug: ctx.workspaceId,
		organizationId: ctx.organizationId,
		userId: ctx.user.id
	});
}

function assertReadablePath(ctx: AuthenticatedMcpContext, rawPath: string): string {
	const parsed = pagePathSchema.safeParse(rawPath);
	if (!parsed.success) {
		throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid page path');
	}
	if (!canAccessPage(ctx.role, 'pages:read', parsed.data)) {
		throw new McpToolError(`Page not found or not accessible: /${parsed.data}`);
	}
	return parsed.data;
}

function assertWritablePath(ctx: AuthenticatedMcpContext, rawPath: string): string {
	const parsed = pagePathSchema.safeParse(rawPath);
	if (!parsed.success) {
		throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid page path');
	}
	if (!canAccessPage(ctx.role, 'pages:write', parsed.data)) {
		throw new McpToolError(`Write access denied for path: /${parsed.data}`);
	}
	return parsed.data;
}

export const MCP_TOOLS: RegisteredMcpTool[] = [
	{
		name: 'get_agent_guide',
		description:
			'Return the complete Wiki KB authoring playbook (path conventions, [[wikilinks]] for Knowledge Graph, Mermaid/KaTeX/PlantUML/Kroki/Excalidraw syntax, and approval workflow). Call this first if you are unfamiliar with this wiki.',
		readOnly: true,
		requiredScopes: ['mcp:read'],
		requiredPermissions: ['mcp:use'],
		inputSchema: {
			type: 'object',
			properties: {}
		},
		execute: async (ctx) => ({
			workspaceId: ctx.workspaceId,
			tokenScopes: ctx.token.scopes,
			guideMarkdown: buildWikiKbSkillMarkdown()
		})
	},
	{
		name: 'list_pages',
		description: 'List all accessible wiki pages in the token workspace.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			properties: {
				prefix: { type: 'string', description: 'Optional path prefix filter (e.g. "guides")' }
			}
		},
		execute: async (ctx, args) => {
			const pages = await listPageSummaries(ctx.workspaceId, ctx.role, readerFor(ctx));
			const prefix = typeof args.prefix === 'string' ? normalizePagePath(args.prefix) : '';
			return pages
				.filter((p) => (!prefix ? true : p.path === prefix || p.path.startsWith(`${prefix}/`)))
				.map((p) => ({
					path: p.path,
					title: p.title,
					description: p.description,
					tags: p.tags,
					publishState: p.publishState,
					updatedAt: p.updatedAt
				}));
		}
	},
	{
		name: 'search_pages',
		description: 'Search wiki pages by keywords, tags, or publish state.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Search query string' },
				tags: { type: 'array', items: { type: 'string' }, description: 'Optional tag filters' },
				limit: { type: 'number', description: 'Max results (1-50)' }
			}
		},
		execute: async (ctx, args) => {
			const parsed = searchPagesSchema.safeParse({
				query: typeof args.query === 'string' ? args.query : '',
				tags: Array.isArray(args.tags) ? args.tags : [],
				publishState: 'all',
				limit: typeof args.limit === 'number' ? Math.min(50, Math.max(1, args.limit)) : 20
			});
			if (!parsed.success) {
				throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid search input');
			}
			return searchPages(parsed.data, ctx.workspaceId, ctx.role, readerFor(ctx));
		}
	},
	{
		name: 'get_page',
		description: 'Read a wiki page by path including its Markdown content, tags, TOC, and backlinks.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			required: ['path'],
			properties: {
				path: { type: 'string', description: 'Wiki page path (e.g. "guides/getting-started")' }
			}
		},
		execute: async (ctx, args) => {
			const pagePath = assertReadablePath(ctx, String(args.path ?? ''));
			const detail = await getPageDetailByPath(pagePath, ctx.workspaceId, ctx.role, readerFor(ctx));
			if (!detail) {
				throw new McpToolError(`Page not found or not accessible: /${pagePath}`);
			}
			return {
				path: detail.path,
				title: detail.title,
				description: detail.description,
				tags: detail.tags,
				publishState: detail.publishState,
				content: detail.content,
				toc: detail.toc,
				outboundLinks: detail.outboundLinks,
				backlinks: detail.backlinks,
				updatedAt: detail.updatedAt
			};
		}
	},
	{
		name: 'search_docs',
		description:
			'Search wiki documentation by keywords, tags, or publish state. Results are filtered by the token workspace, visibility, and RBAC page rules.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Search query string' },
				q: { type: 'string', description: 'Alias for query' },
				tags: { type: 'array', items: { type: 'string' }, description: 'Optional tag filters' },
				publishState: { type: 'string', enum: ['all', 'published', 'draft'] },
				limit: { type: 'number', description: 'Max results (1-50)' }
			}
		},
		execute: async (ctx, args) => {
			const rawQuery =
				typeof args.query === 'string'
					? args.query
					: typeof args.q === 'string'
						? args.q
						: typeof args.term === 'string'
							? args.term
							: '';
			const rawLimit =
				typeof args.limit === 'number' && Number.isFinite(args.limit)
					? Math.min(50, Math.max(1, Math.floor(args.limit)))
					: 20;
			const parsed = searchPagesSchema.safeParse({
				query: rawQuery,
				tags: Array.isArray(args.tags)
					? args.tags.filter((tag): tag is string => typeof tag === 'string')
					: [],
				publishState:
					args.publishState === 'published' || args.publishState === 'draft'
						? args.publishState
						: 'all',
				limit: rawLimit
			});
			if (!parsed.success) {
				throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid search input');
			}
			return searchPages(parsed.data, ctx.workspaceId, ctx.role, readerFor(ctx));
		}
	},
	{
		name: 'get_page_by_slug',
		description:
			'Read a wiki page by its slug/path including Markdown content, tags, TOC, and links. Enforces token workspace, visibility, and RBAC page rules.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			required: ['slug'],
			properties: {
				slug: {
					type: 'string',
					description: 'Wiki page slug/path (e.g. "guides/getting-started")'
				},
				path: { type: 'string', description: 'Alias for slug' }
			}
		},
		execute: async (ctx, args) => {
			const raw =
				typeof args.slug === 'string'
					? args.slug
					: typeof args.path === 'string'
						? args.path
						: '';
			const pagePath = assertReadablePath(ctx, raw);
			const detail = await getPageDetailByPath(pagePath, ctx.workspaceId, ctx.role, readerFor(ctx));
			if (!detail) {
				throw new McpToolError(`Page not found or not accessible: /${pagePath}`);
			}
			return {
				slug: detail.path,
				path: detail.path,
				title: detail.title,
				description: detail.description,
				tags: detail.tags,
				publishState: detail.publishState,
				content: detail.content,
				toc: detail.toc,
				outboundLinks: detail.outboundLinks,
				backlinks: detail.backlinks,
				updatedAt: detail.updatedAt
			};
		}
	},
	{
		name: 'list_nav_tree',
		description:
			'Return the accessible workspace navigation tree of folders and pages, filtered by token workspace, visibility, and RBAC page rules.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: { type: 'object', properties: {} },
		execute: async (ctx) => {
			const sanitize = (nodes: TreeNode[]): Omit<TreeNode, 'pageId'>[] => {
				const result: Omit<TreeNode, 'pageId'>[] = [];
				for (const node of nodes) {
					const children = sanitize(node.children ?? []);
					if (node.kind === 'folder' && children.length === 0) {
						// Keep a folder only when it is a necessary parent of visible children.
						continue;
					}
					const { pageId: _pageId, ...safeNode } = node;
					result.push({ ...safeNode, children });
				}
				return result;
			};
			return sanitize(await getSidebarTree(ctx.workspaceId, ctx.role, readerFor(ctx)));
		}
	},
	{
		name: 'list_api_endpoints',
		description:
			'List agent-ready public documentation endpoints and MCP connection endpoints.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read', 'mcp:use'],
		inputSchema: { type: 'object', properties: {} },
		execute: async (ctx) => {
			const endpoints: AgentApiEndpoint[] = [...AGENT_API_ENDPOINTS];
			try {
				const publicPages = await getPublicPages(ctx.workspaceId);
				if (publicPages.length === 0) return endpoints;
				const manifest = await getPublicWorkspaceDocsManifest(ctx.workspaceId);
				const openapi = manifest?.openapi;
				if (!openapi) return endpoints;
				const publicPaths = new Set(publicPages.map((page) => page.path));
				const direct = openapi.content ?? openapi.spec;
				const directIsPublic = !openapi.page || publicPaths.has(openapi.page);
				const inputs: Array<string | Record<string, unknown>> = [];
				const addedInputs = new Set<string>();
				const addInput = (input: string | Record<string, unknown>) => {
					const key = typeof input === 'string' ? input : JSON.stringify(input);
					if (addedInputs.has(key)) return;
					addedInputs.add(key);
					inputs.push(input);
				};
				let directAdded = false;
				const addDirect = () => {
					if (!directIsPublic || direct === undefined || directAdded) return;
					directAdded = true;
					addInput(direct);
				};
				for (const page of publicPages) {
					const ref = page.openapi?.trim();
					if (!ref) {
						addDirect();
						continue;
					}
					if (openapi.sources && Object.hasOwn(openapi.sources, ref)) {
						const source = openapi.sources[ref];
						const content = source?.content ?? source?.spec;
						if (content !== undefined) addInput(content);
					} else if (openapi.source === ref || !openapi.source) {
						addDirect();
					} else if (ref.startsWith('{') || ref.includes('\n') || ref.startsWith('openapi:')) {
						addInput(ref);
					}
				}
				const seen = new Set(endpoints.map((item) => `${item.method} ${item.path}`));
				for (const input of inputs) {
					const summary = parseOpenApiDocument(input);
					for (const operation of summary.operations) {
						const key = `${operation.method} ${operation.path}`;
						if (seen.has(key)) continue;
						seen.add(key);
						endpoints.push({
							method: operation.method,
							path: operation.path,
							description: operation.summary || operation.description || 'OpenAPI operation',
							auth: operation.auth ?? 'none'
						});
					}
				}
			} catch {
				// Malformed OpenAPI config should not break the endpoint listing tool.
			}
			return endpoints;
		}
	},
	{
		name: 'list_tags',
		description: 'List all tags and page counts in the workspace.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: { type: 'object', properties: {} },
		execute: async (ctx) => {
			return listTagsWithCounts(ctx.workspaceId, ctx.role, readerFor(ctx));
		}
	},
	{
		name: 'get_knowledge_graph',
		description: 'Return the Wiki KB knowledge graph (nodes, page_links edges, orphans, broken links).',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: { type: 'object', properties: {} },
		execute: async (ctx) => {
			return buildKnowledgeGraph(ctx.workspaceId, ctx.role, readerFor(ctx));
		}
	},
	{
		name: 'get_page_comments',
		description: 'Read comments and inline text annotations for a specific wiki page.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'comments:read'],
		requiredPermissions: ['comments:read', 'pages:read'],
		inputSchema: {
			type: 'object',
			required: ['path'],
			properties: {
				path: { type: 'string', description: 'Wiki page path' }
			}
		},
		execute: async (ctx, args) => {
			const pagePath = assertReadablePath(ctx, String(args.path ?? ''));
			const page = await getPageDetailByPath(pagePath, ctx.workspaceId, ctx.role, readerFor(ctx));
			if (!page) throw new McpToolError(`Page not found or not accessible: /${pagePath}`);
			return getPageCommentThreads(pagePath, ctx.workspaceId, ctx.role);
		}
	},
	{
		name: 'create_page',
		description: 'Create a new Markdown wiki page at the specified path.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'pages:write'],
		requiredPermissions: ['pages:write'],
		inputSchema: {
			type: 'object',
			required: ['path', 'title', 'content'],
			properties: {
				path: { type: 'string', description: 'Target page path (e.g. "notes/mcp-summary")' },
				title: { type: 'string', description: 'Page title' },
				description: { type: 'string', description: 'Short page summary' },
				content: { type: 'string', description: 'Markdown body' },
				tags: { type: 'array', items: { type: 'string' } },
				publishState: { type: 'string', enum: ['published', 'draft'] }
			}
		},
		execute: async (ctx, args) => {
			const pagePath = assertWritablePath(ctx, String(args.path ?? ''));
			const parsed = createPageSchema.safeParse({
				path: pagePath,
				title: args.title,
				description: args.description ?? '',
				icon: '',
				content: args.content ?? '',
				tags: args.tags ?? [],
				publishState: args.publishState ?? 'published',
				reason: `Created via MCP (${ctx.token.name})`
			});
			if (!parsed.success) {
				throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid page fields');
			}
			try {
				const created = await createPage(parsed.data, ctx.workspaceId);
				return { path: created.path, title: created.title, versionCount: created.versionCount };
			} catch (err) {
				throw new McpToolError(err instanceof Error ? err.message : 'Unable to create page');
			}
		}
	},
	{
		name: 'update_page',
		description: 'Update an existing wiki page and record a new version snapshot.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'pages:write'],
		requiredPermissions: ['pages:write'],
		inputSchema: {
			type: 'object',
			required: ['path', 'content'],
			properties: {
				path: { type: 'string', description: 'Existing page path' },
				title: { type: 'string', description: 'Optional updated title' },
				description: { type: 'string', description: 'Optional updated description' },
				content: { type: 'string', description: 'Full replacement Markdown body' },
				tags: { type: 'array', items: { type: 'string' } },
				reason: { type: 'string', description: 'Revision reason' }
			}
		},
		execute: async (ctx, args) => {
			const pagePath = assertWritablePath(ctx, String(args.path ?? ''));
			const existing = await getPageDetailByPath(pagePath, ctx.workspaceId, ctx.role, readerFor(ctx));
			if (!existing) {
				throw new McpToolError(`Page not found: /${pagePath}`);
			}
			try {
				const updated = await updatePage(
					{
						currentPath: pagePath,
						path: pagePath,
						title: typeof args.title === 'string' && args.title.trim() ? args.title.trim() : existing.title,
						description: typeof args.description === 'string' ? args.description.trim() : existing.description,
						icon: existing.icon,
						content: String(args.content ?? ''),
						tags: Array.isArray(args.tags) ? args.tags.map(String) : existing.tags,
						publishState: existing.publishState,
						reason:
							typeof args.reason === 'string' && args.reason.trim()
								? `${args.reason.trim()} (via MCP)`
								: `Updated via MCP (${ctx.token.name})`
					},
					ctx.workspaceId
				);
				return { path: updated.path, title: updated.title, versionCount: updated.versionCount };
			} catch (err) {
				throw new McpToolError(err instanceof Error ? err.message : 'Unable to update page');
			}
		}
	},
	{
		name: 'add_comment',
		description: 'Post a comment or inline text annotation on a wiki page.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'comments:write'],
		requiredPermissions: ['comments:write', 'pages:read'],
		inputSchema: {
			type: 'object',
			required: ['path', 'body'],
			properties: {
				path: { type: 'string', description: 'Wiki page path' },
				body: { type: 'string', description: 'Comment text' },
				quoteText: { type: 'string', description: 'Optional highlighted quote for inline annotation' }
			}
		},
		execute: async (ctx, args) => {
			const pagePath = assertReadablePath(ctx, String(args.path ?? ''));
			const body = String(args.body ?? '').trim();
			if (!body) throw new McpToolError('Comment body cannot be empty');
			return addPageComment(
				{
					pagePath,
					body,
					quoteText: typeof args.quoteText === 'string' ? args.quoteText.trim() : '',
					parentId: '',
					sectionId: ''
				},
				{ id: ctx.user.id, name: `${ctx.user.name} (MCP)`, role: ctx.user.role, rbacRole: ctx.role },
				ctx.workspaceId
			);
		}
	},
	{
		name: 'submit_edit_proposal',
		description: 'Submit a proposed page edit to the Pending Approvals review queue.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'approvals:submit'],
		requiredPermissions: ['approvals:submit', 'pages:read'],
		inputSchema: {
			type: 'object',
			required: ['path', 'content'],
			properties: {
				path: { type: 'string', description: 'Target existing page path' },
				title: { type: 'string', description: 'Optional proposed title' },
				content: { type: 'string', description: 'Proposed Markdown content' },
				reason: { type: 'string', description: 'Reason for the proposed change' }
			}
		},
		execute: async (ctx, args) => {
			const pagePath = assertReadablePath(ctx, String(args.path ?? ''));
			const existing = await getPageDetailByPath(pagePath, ctx.workspaceId, ctx.role, readerFor(ctx));
			if (!existing) throw new McpToolError(`Page not found: /${pagePath}`);

			const proposal = await submitEditProposal(
				{
					pagePath,
					title: typeof args.title === 'string' && args.title.trim() ? args.title.trim() : existing.title,
					description: existing.description,
					icon: existing.icon,
					content: String(args.content ?? ''),
					tags: existing.tags,
					publishState: existing.publishState,
					reason:
						typeof args.reason === 'string' && args.reason.trim()
							? `${args.reason.trim()} (via MCP)`
							: `Proposed via MCP (${ctx.token.name})`
				},
				{ id: ctx.user.id, name: `${ctx.user.name} (MCP)`, role: ctx.user.role },
				ctx.workspaceId
			);
			return { proposalId: proposal.id, status: proposal.status, pagePath: proposal.pagePath };
		}
	},
	{
		name: 'list_notes',
		description: 'List quick notes and daily notes in the workspace.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'notes:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			properties: {
				view: {
					type: 'string',
					enum: ['active', 'pinned', 'daily', 'archived', 'all'],
					description: 'Filter notes by view (default: active)'
				},
				tag: { type: 'string', description: 'Optional lowercase tag filter' },
				query: { type: 'string', description: 'Optional substring filter' }
			}
		},
		execute: async (ctx, args) => {
			const viewRaw = typeof args.view === 'string' ? args.view : 'active';
			const view = ['active', 'pinned', 'daily', 'archived', 'all'].includes(viewRaw)
				? (viewRaw as 'active' | 'pinned' | 'daily' | 'archived' | 'all')
				: 'active';
			return listWorkspaceNotes(ctx.workspaceId, {
				view,
				tag: typeof args.tag === 'string' ? args.tag : '',
				query: typeof args.query === 'string' ? args.query : ''
			});
		}
	},
	{
		name: 'get_note',
		description: 'Read a note by its UUID including full Markdown content and checklist items.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'notes:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			required: ['id'],
			properties: {
				id: { type: 'string', description: 'Note UUID' }
			}
		},
		execute: async (ctx, args) => {
			const id = String(args.id ?? '').trim();
			if (!id) throw new McpToolError('Note id is required');
			const note = await getNoteDetail(id, ctx.workspaceId);
			if (!note) throw new McpToolError(`Note not found: ${id}`);
			return {
				id: note.id,
				title: note.title,
				content: note.content,
				tags: note.tags,
				color: note.color,
				isPinned: note.isPinned,
				isArchived: note.isArchived,
				isDaily: note.isDaily,
				dailyDate: note.dailyDate,
				linkedPagePath: note.linkedPagePath,
				checklist: note.checklist,
				updatedAt: note.updatedAt
			};
		}
	},
	{
		name: 'create_note',
		description: 'Create a new quick note in the workspace.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'notes:write'],
		requiredPermissions: ['notes:write'],
		inputSchema: {
			type: 'object',
			properties: {
				title: { type: 'string', description: 'Note title' },
				content: { type: 'string', description: 'Markdown body (supports - [ ] checklists)' },
				tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags' },
				color: {
					type: 'string',
					enum: ['default', 'amber', 'emerald', 'sky', 'violet', 'rose'],
					description: 'Optional color accent'
				},
				isPinned: { type: 'boolean', description: 'Pin note to top' },
				linkedPagePath: { type: 'string', description: 'Optional linked wiki page path' }
			}
		},
		execute: async (ctx, args) => {
			const parsed = createNoteSchema.safeParse({
				title: args.title,
				content: args.content,
				tags: args.tags,
				color: args.color,
				isPinned: args.isPinned,
				linkedPagePath: args.linkedPagePath
			});
			if (!parsed.success) {
				throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid note payload');
			}
			const created = await createNote(
				parsed.data,
				{ id: ctx.user.id, name: `${ctx.user.name} (MCP)` },
				ctx.workspaceId
			);
			return { id: created.id, title: created.title, updatedAt: created.updatedAt };
		}
	},
	{
		name: 'update_note',
		description: 'Update an existing workspace note.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'notes:write'],
		requiredPermissions: ['notes:write'],
		inputSchema: {
			type: 'object',
			required: ['id'],
			properties: {
				id: { type: 'string', description: 'Note record ID' },
				title: { type: 'string' },
				content: { type: 'string' },
				tags: { type: 'array', items: { type: 'string' } },
				color: { type: 'string', enum: ['default', 'amber', 'emerald', 'sky', 'violet', 'rose'] },
				isPinned: { type: 'boolean' },
				isArchived: { type: 'boolean' },
				linkedPagePath: { type: 'string' }
			}
		},
		execute: async (ctx, args) => {
			const id = String(args.id ?? '').trim();
			const existing = await getNoteDetail(id, ctx.workspaceId);
			if (!existing) throw new McpToolError(`Note not found: ${id}`);

			const parsed = updateNoteSchema.safeParse({
				id,
				title: typeof args.title === 'string' ? args.title : existing.title,
				content: typeof args.content === 'string' ? args.content : existing.content,
				tags: Array.isArray(args.tags) ? args.tags : existing.tags,
				color: typeof args.color === 'string' ? args.color : existing.color,
				isPinned: typeof args.isPinned === 'boolean' ? args.isPinned : existing.isPinned,
				isArchived: typeof args.isArchived === 'boolean' ? args.isArchived : existing.isArchived,
				linkedPagePath:
					typeof args.linkedPagePath === 'string' ? args.linkedPagePath : existing.linkedPagePath
			});
			if (!parsed.success) {
				throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid note update payload');
			}
			const updated = await updateNote(parsed.data, ctx.workspaceId);
			return { id: updated.id, title: updated.title, updatedAt: updated.updatedAt };
		}
	},
	{
		name: 'delete_note',
		description: 'Permanently delete a note by ID.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'notes:write'],
		requiredPermissions: ['notes:write'],
		inputSchema: {
			type: 'object',
			required: ['id'],
			properties: {
				id: { type: 'string', description: 'Note record ID' }
			}
		},
		execute: async (ctx, args) => {
			const id = String(args.id ?? '').trim();
			if (!id) throw new McpToolError('Note id is required');
			return deleteNote(id, ctx.workspaceId);
		}
	},
	{
		name: 'list_kanban_boards',
		description: 'List all Kanban boards and their columns and summary counts in the workspace.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'tasks:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			properties: {}
		},
		execute: async (ctx) => listWorkspaceBoards(ctx.workspaceId)
	},
	{
		name: 'get_kanban_board',
		description: 'Get a Kanban board with its columns and ordered task cards.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'tasks:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: {
			type: 'object',
			required: ['boardId'],
			properties: {
				boardId: { type: 'string', description: 'Kanban board UUID' }
			}
		},
		execute: async (ctx, args) => {
			const boardId = String(args.boardId ?? '').trim();
			if (!boardId) throw new McpToolError('boardId is required');
			const result = await getBoardWithTasks(boardId, ctx.workspaceId);
			if (!result) throw new McpToolError(`Kanban board not found: ${boardId}`);
			return result;
		}
	},
	{
		name: 'create_kanban_task',
		description: 'Create a new task card on a Kanban board column.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'tasks:write'],
		requiredPermissions: ['tasks:write'],
		inputSchema: {
			type: 'object',
			required: ['boardId', 'columnId', 'title'],
			properties: {
				boardId: { type: 'string', description: 'Target Kanban board ID' },
				columnId: { type: 'string', description: 'Target column ID (e.g. "todo", "in-progress")' },
				title: { type: 'string', description: 'Task card title' },
				description: { type: 'string', description: 'Optional Markdown task description' },
				priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
				dueDate: { type: 'string', description: 'Optional YYYY-MM-DD due date' },
				tags: { type: 'array', items: { type: 'string' } },
				assigneeName: { type: 'string', description: 'Optional assignee display name' },
				linkedPagePath: { type: 'string', description: 'Optional linked wiki page path' },
				linkedNoteId: { type: 'string', description: 'Optional linked note ID' }
			}
		},
		execute: async (ctx, args) => {
			const parsed = createTaskSchema.safeParse({
				boardId: args.boardId,
				columnId: args.columnId,
				title: args.title,
				description: args.description,
				priority: args.priority,
				dueDate: args.dueDate,
				tags: args.tags,
				assigneeName: args.assigneeName,
				linkedPagePath: args.linkedPagePath,
				linkedNoteId: args.linkedNoteId
			});
			if (!parsed.success) {
				throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid task payload');
			}
			return createTask(parsed.data, `${ctx.user.name} (MCP)`, ctx.workspaceId);
		}
	},
	{
		name: 'update_kanban_task',
		description: 'Update an existing Kanban task card fields (title, description, priority, due date, tags, checklist, or column).',
		readOnly: false,
		requiredScopes: ['mcp:write', 'tasks:write'],
		requiredPermissions: ['tasks:write'],
		inputSchema: {
			type: 'object',
			required: ['id', 'title'],
			properties: {
				id: { type: 'string', description: 'Task record ID' },
				title: { type: 'string' },
				columnId: { type: 'string' },
				description: { type: 'string' },
				priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
				dueDate: { type: 'string' },
				tags: { type: 'array', items: { type: 'string' } },
				assigneeId: { type: 'string' },
				assigneeName: { type: 'string' },
				linkedPagePath: { type: 'string' },
				linkedNoteId: { type: 'string' }
			}
		},
		execute: async (ctx, args) => {
			const parsed = updateTaskSchema.safeParse({
				id: args.id,
				columnId: args.columnId,
				title: args.title,
				description: args.description,
				priority: args.priority,
				dueDate: args.dueDate,
				tags: args.tags,
				assigneeId: args.assigneeId,
				assigneeName: args.assigneeName,
				linkedPagePath: args.linkedPagePath,
				linkedNoteId: args.linkedNoteId
			});
			if (!parsed.success) {
				throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid task update payload');
			}
			return updateTask(parsed.data, ctx.workspaceId);
		}
	},
	{
		name: 'move_kanban_task',
		description: 'Move a Kanban task card to another column and/or position index.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'tasks:write'],
		requiredPermissions: ['tasks:write'],
		inputSchema: {
			type: 'object',
			required: ['id', 'targetColumnId'],
			properties: {
				id: { type: 'string', description: 'Task record ID' },
				targetColumnId: { type: 'string', description: 'Destination column ID' },
				targetIndex: { type: 'number', description: '0-based target index in destination column (default 0)' }
			}
		},
		execute: async (ctx, args) => {
			const parsed = moveTaskSchema.safeParse({
				id: args.id,
				targetColumnId: args.targetColumnId,
				targetIndex: typeof args.targetIndex === 'number' ? args.targetIndex : 0
			});
			if (!parsed.success) {
				throw new McpToolError(parsed.error.issues[0]?.message || 'Invalid move payload');
			}
			const updated = await moveTask(parsed.data, ctx.workspaceId);
			return {
				boardId: updated.board.id,
				taskCount: updated.board.taskCount,
				movedTaskId: parsed.data.id,
				targetColumnId: parsed.data.targetColumnId
			};
		}
	},
	{
		name: 'delete_kanban_task',
		description: 'Permanently delete a Kanban task card by ID.',
		readOnly: false,
		requiredScopes: ['mcp:write', 'tasks:write'],
		requiredPermissions: ['tasks:write'],
		inputSchema: {
			type: 'object',
			required: ['id'],
			properties: {
				id: { type: 'string', description: 'Task record ID' }
			}
		},
		execute: async (ctx, args) => {
			const id = String(args.id ?? '').trim();
			if (!id) throw new McpToolError('Task id is required');
			return deleteTask(id, ctx.workspaceId);
		}
	}
];

export function listPublicToolCatalog() {
	return MCP_TOOLS.map((t) => ({
		name: t.name,
		description: t.description,
		readOnly: t.readOnly,
		requiredScopes: t.requiredScopes
	}));
}
