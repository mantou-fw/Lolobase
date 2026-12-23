import {
	buildWikiKbSkillMarkdown,
	MCP_AGENT_GUIDE_URI,
	MCP_PROMPTS,
	MCP_SERVER_INSTRUCTIONS
} from '../../domain/mcp/mcp-guide.js';
import { canAccessPage } from '../../domain/rbac/rbac.policy.js';
import { getPageDetailByPath, listPageSummaries } from '../services/page.service.js';
import { recordMcpToolCall } from '../services/analytics.service.js';
import type { AuthenticatedMcpContext } from '../services/mcp-token.service.js';
import { mcpReader } from '../../domain/page/page-access.js';
import { hasAllTokenScopes, mayCallMcpTool, McpToolError } from './context.js';
import { MCP_TOOLS } from './tools.js';
import { withTx } from '../db/client.js';
import { runWithTenantContext } from '../db/tenant-context.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26';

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

function formatToolList(ctx: AuthenticatedMcpContext) {
	return {
		tools: MCP_TOOLS.filter((tool) => mayCallMcpTool(ctx, tool)).map((tool) => ({
			name: tool.name,
			description: tool.description,
			inputSchema: tool.inputSchema,
			annotations: {
				readOnlyHint: tool.readOnly
			}
		}))
	};
}

async function handleToolCall(
	ctx: AuthenticatedMcpContext,
	params: Record<string, unknown> | undefined
) {
	const name = typeof params?.name === 'string' ? params.name.trim() : '';
	const args =
		params?.arguments && typeof params.arguments === 'object'
			? (params.arguments as Record<string, unknown>)
			: {};
	const startedAt = Date.now();
	let success = false;

	try {
		const tool = MCP_TOOLS.find((item) => item.name === name);
		if (!tool || !mayCallMcpTool(ctx, tool)) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Tool "${name}" is not available for this token or role.` }]
			};
		}

		try {
			const data = await tool.execute(ctx, args);
			success = true;
			return {
				content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
			};
		} catch (err) {
			if (err instanceof McpToolError) {
				return {
					isError: true,
					content: [{ type: 'text', text: err.message }]
				};
			}
			console.error(
				'[mcp] tool execution failed:',
				err instanceof Error ? err.message : 'unknown error'
			);
			return {
				isError: true,
				content: [{ type: 'text', text: 'Tool execution failed' }]
			};
		}
	} finally {
		if (name) {
			await recordMcpToolCall({
				workspaceSlug: ctx.workspaceId,
				toolName: name.slice(0, 100),
				success,
				durationMs: Date.now() - startedAt
			}).catch(() => {
				// Analytics is best-effort and must never affect the MCP tool response.
			});
		}
	}
}

async function handleResourcesList(ctx: AuthenticatedMcpContext) {
	const guideResource = {
		uri: MCP_AGENT_GUIDE_URI,
		name: 'Wiki KB Agent Skill & Authoring Guide',
		description: 'Complete instructions for AI agents on paths, [[wikilinks]], diagrams, tags, and approval workflows',
		mimeType: 'text/markdown'
	};

	if (!hasAllTokenScopes(ctx, ['mcp:read', 'pages:read'])) {
		return { resources: hasAllTokenScopes(ctx, ['mcp:read']) ? [guideResource] : [] };
	}
	const reader = mcpReader(ctx.role, ctx.token.scopes, {
		workspaceSlug: ctx.workspaceId,
		organizationId: ctx.organizationId,
		userId: ctx.user.id
	});
	const pages = await listPageSummaries(ctx.workspaceId, ctx.role, reader);
	return {
		resources: [
			guideResource,
			...pages.map((p) => ({
					uri: `wiki://${ctx.workspaceId}/${p.path}`,
					name: p.title,
					description: p.description || `Wiki page /${p.path}`,
					mimeType: 'text/markdown'
				}))
		]
	};
}

async function handleResourceRead(
	ctx: AuthenticatedMcpContext,
	params: Record<string, unknown> | undefined
) {
	const uri = typeof params?.uri === 'string' ? params.uri : '';
	if (uri === MCP_AGENT_GUIDE_URI) {
		if (!hasAllTokenScopes(ctx, ['mcp:read'])) {
			throw new McpToolError('Token lacks mcp:read scope');
		}
		return {
			contents: [
				{
					uri,
					mimeType: 'text/markdown',
					text: buildWikiKbSkillMarkdown()
				}
			]
		};
	}

	if (!hasAllTokenScopes(ctx, ['mcp:read', 'pages:read'])) {
		throw new McpToolError('Token lacks pages:read scope');
	}
	const prefix = `wiki://${ctx.workspaceId}/`;
	if (!uri.startsWith(prefix)) {
		throw new McpToolError('Resource not found');
	}
	const pagePath = uri.slice(prefix.length);
	if (!canAccessPage(ctx.role, 'pages:read', pagePath)) {
		throw new McpToolError('Resource not found');
	}
	const reader = mcpReader(ctx.role, ctx.token.scopes, {
		workspaceSlug: ctx.workspaceId,
		organizationId: ctx.organizationId,
		userId: ctx.user.id
	});
	const page = await getPageDetailByPath(pagePath, ctx.workspaceId, ctx.role, reader);
	if (!page) {
		throw new McpToolError('Resource not found');
	}
	return {
		contents: [
			{
				uri,
				mimeType: 'text/markdown',
				text: page.content
			}
		]
	};
}

function formatPromptsList() {
	return {
		prompts: MCP_PROMPTS.map((prompt) => ({
			name: prompt.name,
			description: prompt.description,
			arguments: prompt.arguments
		}))
	};
}

function handlePromptGet(params: Record<string, unknown> | undefined) {
	const name = typeof params?.name === 'string' ? params.name : '';
	const prompt = MCP_PROMPTS.find((item) => item.name === name);
	if (!prompt) {
		throw new McpToolError(`Prompt not found: ${name}`);
	}

	const rawArgs =
		params?.arguments && typeof params.arguments === 'object'
			? (params.arguments as Record<string, unknown>)
			: {};
	const stringArgs: Record<string, string> = {};
	for (const [key, value] of Object.entries(rawArgs)) {
		if (typeof value === 'string') stringArgs[key] = value;
	}

	return {
		description: prompt.description,
		messages: prompt.buildMessages(stringArgs)
	};
}

async function handleMcpRpcMessageInner(
	ctx: AuthenticatedMcpContext,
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

	if (req.method === 'notifications/initialized') {
		return null;
	}

	if (req.method === 'ping') {
		return okResponse(id, {});
	}

	if (req.method === 'initialize') {
		return okResponse(id, {
			protocolVersion: MCP_PROTOCOL_VERSION,
			capabilities: {
				tools: { listChanged: false },
				resources: { subscribe: false, listChanged: false },
				prompts: { listChanged: false }
			},
			serverInfo: {
				name: 'wiki-kb-local',
				version: '1.0.0'
			},
			instructions: MCP_SERVER_INSTRUCTIONS
		});
	}

	if (req.method === 'prompts/list') {
		return okResponse(id, formatPromptsList());
	}

	if (req.method === 'prompts/get') {
		try {
			return okResponse(id, handlePromptGet(req.params));
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Unable to load prompt';
			return errorResponse(id, -32602, message);
		}
	}

	if (req.method === 'tools/list') {
		return okResponse(id, formatToolList(ctx));
	}

	if (req.method === 'tools/call') {
		const result = await handleToolCall(ctx, req.params);
		return okResponse(id, result);
	}

	if (req.method === 'resources/list') {
		const result = await handleResourcesList(ctx);
		return okResponse(id, result);
	}

	if (req.method === 'resources/read') {
		try {
			const result = await handleResourceRead(ctx, req.params);
			return okResponse(id, result);
		} catch (err) {
			if (!(err instanceof McpToolError)) {
				console.error(
					'[mcp] resource read failed:',
					err instanceof Error ? err.message : 'unknown error'
				);
			}
			const message =
				err instanceof McpToolError ? err.message : 'Resource not found';
			return errorResponse(id, -32002, message);
		}
	}

	return errorResponse(id, -32601, `Method not found: ${req.method}`);
}

export async function handleMcpRpcMessage(
	ctx: AuthenticatedMcpContext,
	rawBody: unknown
): Promise<JsonRpcResponse | null> {
	if (ctx.organizationId) {
		return runWithTenantContext(
			{ orgId: ctx.organizationId, source: 'session' },
			() => withTx(() => handleMcpRpcMessageInner(ctx, rawBody))
		);
	}
	return handleMcpRpcMessageInner(ctx, rawBody);
}
