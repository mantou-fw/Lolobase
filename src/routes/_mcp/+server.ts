import { createHash } from 'node:crypto';
import { json, type RequestHandler } from '@sveltejs/kit';
import { handleMcpRpcMessage, MCP_PROTOCOL_VERSION } from '#lib/server/mcp/protocol.js';
import { authenticateMcpBearerToken } from '#lib/server/services/mcp-token.service.js';
import type { AuthenticatedMcpContext } from '#lib/server/services/mcp-token.service.js';
import { readLimitedJsonBody } from '#lib/server/security/request-body.js';
import {
	getMcpIpRateLimiter,
	getMcpTokenRateLimiter,
	resolveMcpRouteLimits
} from '#lib/server/security/route-limits.js';

const MCP_HEADERS: Record<string, string> = {
	'Cache-Control': 'private, no-store',
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
	'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version'
};

function unauthorizedResponse(message: string): Response {
	return json(
		{
			error: message
		},
		{
			status: 401,
			headers: {
				...MCP_HEADERS,
				'WWW-Authenticate': 'Bearer realm="wiki-kb-mcp"'
			}
		}
	);
}

function rateLimitedResponse(retryAfterSeconds: number): Response {
	return json(
		{ error: 'Too many MCP requests. Please try again shortly.' },
		{
			status: 429,
			headers: {
				...MCP_HEADERS,
				'Retry-After': String(Math.max(1, retryAfterSeconds))
			}
		}
	);
}

function hashedClientKey(getClientAddress: (() => string) | undefined, prefix: string): string {
	let address = '';
	try {
		address = (typeof getClientAddress === 'function' ? getClientAddress() : '')?.trim() || '';
	} catch {
		address = '';
	}
	const digest = createHash('sha256').update(address || 'unknown').digest('hex').slice(0, 24);
	return `${prefix}:${digest}`;
}

async function authenticateAndRateLimit(
	request: Request,
	getClientAddress: (() => string) | undefined
): Promise<{ ok: true; context: AuthenticatedMcpContext } | { ok: false; response: Response }> {
	const auth = await authenticateMcpBearerToken(request.headers.get('authorization'));
	if (!auth.ok) {
		// Unauthenticated/invalid token attempts consume the per-IP bucket
		// (hashed key only; raw IPs are never persisted or logged).
		const ipLimit = getMcpIpRateLimiter().consume(
			hashedClientKey(getClientAddress, 'mcp-ip')
		);
		if (!ipLimit.allowed) return { ok: false, response: rateLimitedResponse(ipLimit.retryAfterSeconds) };
		return { ok: false, response: unauthorizedResponse(auth.message) };
	}
	const tokenLimit = getMcpTokenRateLimiter().consume(`mcp-token:${auth.context.token.id}`);
	if (!tokenLimit.allowed) {
		return { ok: false, response: rateLimitedResponse(tokenLimit.retryAfterSeconds) };
	}
	return { ok: true, context: auth.context };
}

export const OPTIONS: RequestHandler = async () => {
	return new Response(null, { status: 204, headers: MCP_HEADERS });
};

export const GET: RequestHandler = async ({ request, getClientAddress }) => {
	const auth = await authenticateAndRateLimit(
		request,
		getClientAddress as (() => string) | undefined
	);
	if (!auth.ok) return auth.response;

	const accept = request.headers.get('accept') ?? '';
	if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
		return new Response('SSE stream not offered on stateless MCP endpoint; use POST', {
			status: 405,
			headers: {
				...MCP_HEADERS,
				Allow: 'POST, DELETE, OPTIONS'
			}
		});
	}

	return json(
		{
			name: 'wiki-kb-local',
			protocolVersion: MCP_PROTOCOL_VERSION,
			transport: 'streamable-http',
			workspaceId: auth.context.workspaceId,
			user: {
				id: auth.context.user.id,
				name: auth.context.user.name,
				role: auth.context.user.role
			},
			scopes: auth.context.token.scopes,
			expiresAt: auth.context.token.expiresAt
		},
		{ headers: MCP_HEADERS }
	);
};

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const auth = await authenticateAndRateLimit(
		request,
		getClientAddress as (() => string) | undefined
	);
	if (!auth.ok) return auth.response;
	const ctx = auth.context;
	const limits = resolveMcpRouteLimits();

	const bodyResult = await readLimitedJsonBody(request, limits.maxBodyBytes);
	if (!bodyResult.ok) {
		const isTooLarge = bodyResult.status === 413;
		return json(
			{
				jsonrpc: '2.0',
				id: null,
				error: {
					code: isTooLarge ? -32600 : -32700,
					message: isTooLarge
						? 'Invalid Request: request payload too large'
						: 'Parse error: invalid JSON payload'
				}
			},
			{ status: bodyResult.status, headers: MCP_HEADERS }
		);
	}
	const payload = bodyResult.value;

	if (Array.isArray(payload)) {
		if (payload.length === 0) {
			return json(
				{
					jsonrpc: '2.0',
					id: null,
					error: { code: -32600, message: 'Invalid Request: empty JSON-RPC batch' }
				},
				{ status: 400, headers: MCP_HEADERS }
			);
		}
		if (payload.length > limits.maxBatchItems) {
			return json(
				{
					jsonrpc: '2.0',
					id: null,
					error: {
						code: -32600,
						message: `Invalid Request: JSON-RPC batch exceeds maximum of ${limits.maxBatchItems} items`
					}
				},
				{ status: 400, headers: MCP_HEADERS }
			);
		}
		// Bounded concurrency worker pool (never Promise.all over unbounded items).
		const responses: Array<Awaited<ReturnType<typeof handleMcpRpcMessage>>> = new Array(
			payload.length
		).fill(null);
		const workerCount = Math.min(limits.maxBatchConcurrency, payload.length);
		let nextIndex = 0;
		const workers = Array.from({ length: workerCount }, async () => {
			for (;;) {
				const index = nextIndex;
				nextIndex += 1;
				if (index >= payload.length) break;
				const entry = payload[index];
				try {
					responses[index] = await handleMcpRpcMessage(ctx, entry);
				} catch {
					const id =
						entry && typeof entry === 'object' && 'id' in entry
							? ((entry as { id?: string | number | null }).id ?? null)
							: null;
					responses[index] = {
						jsonrpc: '2.0',
						id,
						error: { code: -32603, message: 'Internal error' }
					};
				}
			}
		});
		await Promise.all(workers);
		const filtered = responses.filter((entry) => entry !== null);
		if (filtered.length === 0) {
			return new Response(null, { status: 202, headers: MCP_HEADERS });
		}
		return json(filtered, { headers: MCP_HEADERS });
	}

	let response;
	try {
		response = await handleMcpRpcMessage(ctx, payload);
	} catch {
		return json(
			{
				jsonrpc: '2.0',
				id:
					payload && typeof payload === 'object' && 'id' in payload
						? ((payload as { id?: string | number | null }).id ?? null)
						: null,
				error: { code: -32603, message: 'Internal error' }
			},
			{ status: 200, headers: MCP_HEADERS }
		);
	}
	if (response === null) {
		return new Response(null, { status: 202, headers: MCP_HEADERS });
	}
	return json(response, { headers: MCP_HEADERS });
};

export const DELETE: RequestHandler = async ({ request, getClientAddress }) => {
	const auth = await authenticateAndRateLimit(
		request,
		getClientAddress as (() => string) | undefined
	);
	if (!auth.ok) return auth.response;
	return new Response(null, { status: 204, headers: MCP_HEADERS });
};
