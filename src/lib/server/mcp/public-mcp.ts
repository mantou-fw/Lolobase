import { normalizePagePath } from '../../domain/page/page-path.js';
import { resolvePublicSearchLimits } from '../config/public-search-config.js';
import {
	getPublicDocsShell,
	getPublicExposedPageSummaries,
	getPublicPageRecord,
	getPublicWorkspaceCacheContext
} from '../services/public-docs.service.js';
import { searchPublicDocsHybrid } from '../services/public-search.service.js';
import { MCP_PROTOCOL_VERSION } from './protocol.js';
import { collectOpenApiEndpointsFromManifest, type McpApiEndpoint } from './openapi-endpoints.js';

/** Uniform page-level failure: identical for private/draft/excluded/cross-org/missing. */
export const PUBLIC_MCP_PAGE_NOT_FOUND = 'Page not found.';

export class PublicMcpToolError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PublicMcpToolError';
	}
}

export interface PublicMcpContext {
	/** Workspace resolved from the `[workspace]` route param (never from tool args). */
	workspaceSlug: string;
	userAgent?: string | null;
}

interface PublicMcpToolDefinition {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	execute: (ctx: PublicMcpContext, args: Record<string, unknown>) => Promise<unknown>;
}

interface JsonRpcRequest {
	jsonrpc?: string;
	id?: string | number | null;
	method?: string;
	params?: Record<string, unknown>;
}

interface JsonRpcResponse {
	jsonrpc: '2.0';
	id: string | number | null;
	result?: unknown;
	error?: { code: number; message: string };
}

function okResponse(id: string | number | null, result: unknown): JsonRpcResponse {
	return { jsonrpc: '2.0', id, result };
}

function errorResponse(id: string | number | null, code: number, message: string): JsonRpcResponse {
	return { jsonrpc: '2.0', id, error: { code, message } };
}

function firstString(...values: unknown[]): string {
	for (const value of values) {
		if (typeof value === 'string') return value;
	}
	return '';
}

async function searchDocs(ctx: PublicMcpContext, args: Record<string, unknown>) {
	const query = firstString(args.query, args.q);
	const limits = resolvePublicSearchLimits();
	if (query.length > limits.maxQueryChars) {
		throw new PublicMcpToolError(`Query must be at most ${limits.maxQueryChars} characters`);
	}
	const outcome = await searchPublicDocsHybrid({
		workspaceSlug: ctx.workspaceSlug,
		query,
		version: firstString(args.version) || null,
		tab: firstString(args.tab) || null,
		lang: firstString(args.lang) || null,
		limit:
			typeof args.limit === 'number' || typeof args.limit === 'string' ? args.limit : null,
		userId: null,
		userAgent: ctx.userAgent ?? null
	});
	// A null outcome (workspace unavailable mid-request) degrades to an empty list.
	return { results: outcome?.results ?? [] };
}

async function getPage(ctx: PublicMcpContext, args: Record<string, unknown>) {
	const page = await getPublicPageRecord(
		normalizePagePath(firstString(args.path, args.slug)),
		ctx.workspaceSlug
	);
	if (!page) throw new PublicMcpToolError(PUBLIC_MCP_PAGE_NOT_FOUND);
	return {
		path: page.path,
		title: page.title,
		description: page.description,
		icon: page.icon,
		content: page.content,
		updatedAt: page.updatedAt
	};
}

async function listNav(ctx: PublicMcpContext) {
	const shell = await getPublicDocsShell(ctx.workspaceSlug);
	if (!shell) return { groups: [], tabs: [], versions: [] };
	return { groups: shell.groups, tabs: shell.tabs, versions: shell.versions };
}

async function listApiEndpoints(ctx: PublicMcpContext) {
	const context = await getPublicWorkspaceCacheContext(ctx.workspaceSlug);
	if (!context?.manifest.openapi) return { endpoints: [] as McpApiEndpoint[] };
	const publicPages = await getPublicExposedPageSummaries(ctx.workspaceSlug);
	return {
		endpoints: collectOpenApiEndpointsFromManifest({
			manifest: context.manifest,
			publicPages
		})
	};
}

/**
 * Strictly read-only tool catalog for the anonymous public MCP endpoint.
 * `list_nav_tree` is a thin alias of `list_nav` returning identical output
 * (AMB-P1-9). No write/mutating tool is ever registered here.
 */
export const PUBLIC_MCP_TOOLS: PublicMcpToolDefinition[] = [
	{
		name: 'search_docs',
		description:
			'Search public documentation (hybrid FTS + trigram/CJK + optional vector RRF). Only public, published, non-excluded pages are searchable.',
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Search query (English, Traditional Chinese, or mixed)' },
				q: { type: 'string', description: 'Alias for query' },
				version: { type: 'string', description: 'Optional docs version slug' },
				tab: { type: 'string', description: 'Optional navigation tab slug or label' },
				lang: { type: 'string', description: 'Reserved language hint (no-op in Phase 1)' },
				limit: { type: 'number', description: 'Max results (1-50, default 20)' }
			}
		},
		execute: searchDocs
	},
	{
		name: 'get_page',
		description:
			'Read one public documentation page by path as Markdown. Private, draft, workspace-only, manifest-excluded, cross-org, and missing pages all return the same not-found error.',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Page path (e.g. "guides/getting-started")' },
				slug: { type: 'string', description: 'Alias for path' }
			}
		},
		execute: getPage
	},
	{
		name: 'list_nav',
		description:
			'Return the public documentation navigation (groups, tabs, versions) containing only exposed public pages.',
		inputSchema: { type: 'object', properties: {} },
		execute: listNav
	},
	{
		name: 'list_nav_tree',
		description:
			'Alias of list_nav returning identical navigation output for compatibility with existing MCP clients.',
		inputSchema: { type: 'object', properties: {} },
		execute: listNav
	},
	{
		name: 'list_api_endpoints',
		description:
			'List OpenAPI operations from public documentation specs exposed by this workspace. Returns an empty list when no public spec exists.',
		inputSchema: { type: 'object', properties: {} },
		execute: listApiEndpoints
	}
];

export const PUBLIC_MCP_SERVER_INSTRUCTIONS = [
	'You are connected to a public, anonymous, read-only documentation MCP endpoint.',
	'Only public, published pages that are not excluded by the docs manifest are visible.',
	'Use search_docs, get_page, list_nav (alias list_nav_tree), and list_api_endpoints. No write tools are available.'
].join('\n');

function formatToolList() {
	return {
		tools: PUBLIC_MCP_TOOLS.map((tool) => ({
			name: tool.name,
			description: tool.description,
			inputSchema: tool.inputSchema,
			annotations: { readOnlyHint: true }
		}))
	};
}

async function handleToolCall(
	ctx: PublicMcpContext,
	params: Record<string, unknown> | undefined
) {
	const name = typeof params?.name === 'string' ? params.name.trim() : '';
	const args =
		params?.arguments && typeof params.arguments === 'object'
			? (params.arguments as Record<string, unknown>)
			: {};
	const tool = PUBLIC_MCP_TOOLS.find((item) => item.name === name);
	if (!tool) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Tool "${name}" is not available on this read-only endpoint.` }]
		};
	}
	try {
		const data = await tool.execute(ctx, args);
		return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
	} catch (error) {
		if (error instanceof PublicMcpToolError) {
			return { isError: true, content: [{ type: 'text', text: error.message }] };
		}
		// Never pass internal/SQL error messages to anonymous callers.
		console.error(
			'[public-mcp] tool execution failed:',
			error instanceof Error ? error.message : 'unknown error'
		);
		return { isError: true, content: [{ type: 'text', text: 'Tool execution failed' }] };
	}
}

/**
 * JSON-RPC 2.0 dispatch for the anonymous public MCP endpoint. Mirrors the
 * `/_mcp` request semantics with a read-only tool catalog and no
 * resources/prompts/write capabilities.
 */
export async function handlePublicMcpRpcMessage(
	ctx: PublicMcpContext,
	rawBody: unknown
): Promise<JsonRpcResponse | null> {
	if (!rawBody || typeof rawBody !== 'object') {
		return errorResponse(null, -32600, 'Invalid JSON-RPC request');
	}
	const req = rawBody as JsonRpcRequest;
	const id = req.id ?? null;
	if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
		return errorResponse(id, -32600, 'Expected JSON-RPC 2.0 request object');
	}
	if (req.method === 'notifications/initialized') return null;
	if (req.method === 'ping') return okResponse(id, {});
	if (req.method === 'initialize') {
		return okResponse(id, {
			protocolVersion: MCP_PROTOCOL_VERSION,
			capabilities: { tools: { listChanged: false } },
			serverInfo: { name: 'lolobase-public-mcp', version: '1.0.0' },
			instructions: PUBLIC_MCP_SERVER_INSTRUCTIONS
		});
	}
	if (req.method === 'tools/list') return okResponse(id, formatToolList());
	if (req.method === 'tools/call') return okResponse(id, await handleToolCall(ctx, req.params));
	return errorResponse(id, -32601, `Method not found: ${req.method}`);
}
