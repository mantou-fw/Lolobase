import { buildWikiKbSkillMarkdown } from '../../domain/mcp/mcp-guide.js';
import { normalizePagePath } from '../../domain/page/page-path.js';
import { createPageSchema, pagePathSchema, searchPagesSchema } from '../../domain/page/page.schema.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import { submitEditProposal } from '../services/approval.service.js';
import { addPageComment, getPageCommentThreads } from '../services/comment.service.js';
import { buildKnowledgeGraph } from '../services/graph.service.js';
import {
	createPage,
	getPageDetailByPath,
	listPageSummaries,
	updatePage
} from '../services/page.service.js';
import { searchPages } from '../services/search.service.js';
import { listTagsWithCounts } from '../services/tag.service.js';
import type { AuthenticatedMcpContext } from '../services/mcp-token.service.js';
import { McpToolError, type RegisteredMcpTool } from './context.js';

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
			const pages = await listPageSummaries(ctx.workspaceId);
			const prefix = typeof args.prefix === 'string' ? normalizePagePath(args.prefix) : '';
			return pages
				.filter((p) => canAccessPage(ctx.role, 'pages:read', p.path))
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
			return searchPages(parsed.data, ctx.workspaceId, ctx.role);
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
			const detail = await getPageDetailByPath(pagePath, ctx.workspaceId);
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
		name: 'list_tags',
		description: 'List all tags and page counts in the workspace.',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: { type: 'object', properties: {} },
		execute: async (ctx) => {
			return listTagsWithCounts(ctx.workspaceId);
		}
	},
	{
		name: 'get_knowledge_graph',
		description: 'Return the SurrealDB knowledge graph (nodes, links_to edges, orphans, broken links).',
		readOnly: true,
		requiredScopes: ['mcp:read', 'pages:read'],
		requiredPermissions: ['pages:read'],
		inputSchema: { type: 'object', properties: {} },
		execute: async (ctx) => {
			return buildKnowledgeGraph(ctx.workspaceId, ctx.role);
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
			return getPageCommentThreads(pagePath, ctx.workspaceId);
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
			const existing = await getPageDetailByPath(pagePath, ctx.workspaceId);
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
			const existing = await getPageDetailByPath(pagePath, ctx.workspaceId);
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
