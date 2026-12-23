import { createHash } from 'node:crypto';
import { json, type RequestHandler } from '@sveltejs/kit';
import { handleMcpRpcMessage, MCP_PROTOCOL_VERSION } from '#lib/server/mcp/protocol.js';
import {
	dispatchMcpJsonRpcPayload,
	readMcpJsonRpcPayload
} from '#lib/server/mcp/streamable-http.js';
import { authenticateMcpBearerToken } from '#lib/server/services/mcp-token.service.js';
import type { AuthenticatedMcpContext } from '#lib/server/services/mcp-token.service.js';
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

	const payloadResult = await readMcpJsonRpcPayload(request, limits, MCP_HEADERS);
	if (!payloadResult.ok) return payloadResult.response;

	return dispatchMcpJsonRpcPayload(
		payloadResult.payload,
		limits,
		(entry) => handleMcpRpcMessage(ctx, entry),
		MCP_HEADERS
	);
};

export const DELETE: RequestHandler = async ({ request, getClientAddress }) => {
	const auth = await authenticateAndRateLimit(
		request,
		getClientAddress as (() => string) | undefined
	);
	if (!auth.ok) return auth.response;
	return new Response(null, { status: 204, headers: MCP_HEADERS });
};
