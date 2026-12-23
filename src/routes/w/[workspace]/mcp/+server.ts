import { json, type RequestHandler } from '@sveltejs/kit';
import { normalizeSegment } from '#lib/domain/page/page-path.js';
import { handlePublicMcpRpcMessage, PUBLIC_MCP_TOOLS } from '#lib/server/mcp/public-mcp.js';
import { MCP_PROTOCOL_VERSION } from '#lib/server/mcp/protocol.js';
import {
	dispatchMcpJsonRpcPayload,
	readMcpJsonRpcPayload
} from '#lib/server/mcp/streamable-http.js';
import {
	getMcpIpRateLimiter,
	hashClientAddress,
	resolveMcpRouteLimits
} from '#lib/server/security/route-limits.js';
import { getPublicWorkspaceCacheContext } from '#lib/server/services/public-docs.service.js';

/**
 * Stateless anonymous MCP transport headers: never shared-cacheable, CORS
 * open for browser-based MCP clients. DELETE is not part of Phase 1
 * (D-20261223-09 AMB-P1-2).
 */
const MCP_HEADERS: Record<string, string> = {
	'Cache-Control': 'no-store',
	Vary: 'Cookie',
	'X-Content-Type-Options': 'nosniff',
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id',
	'Access-Control-Max-Age': '600'
};

function notFoundResponse(): Response {
	return new Response('Not found', {
		status: 404,
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'no-store',
			Vary: 'Cookie',
			'X-Content-Type-Options': 'nosniff'
		}
	});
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

/**
 * Anonymous buckets are keyed on a SHA-256 digest of the client address:
 * raw IPs are never stored in limiter state, logs, or responses.
 */
function hashedClientBucket(getClientAddress: (() => string) | undefined): string {
	let address = '';
	try {
		address = (typeof getClientAddress === 'function' ? getClientAddress() : '')?.trim() || '';
	} catch {
		address = '';
	}
	return `public-mcp-ip:${hashClientAddress(address)}`;
}

function consumeRateLimit(
	getClientAddress: (() => string) | undefined
): { allowed: boolean; retryAfterSeconds: number } {
	return getMcpIpRateLimiter().consume(hashedClientBucket(getClientAddress));
}

async function resolveWorkspace(
	workspaceParam: string | undefined
): Promise<{ slug: string } | null> {
	const slug = normalizeSegment(workspaceParam ?? '');
	if (!slug) return null;
	const context = await getPublicWorkspaceCacheContext(slug);
	return context ? { slug: context.slug } : null;
}

export const OPTIONS: RequestHandler = async () => {
	return new Response(null, { status: 204, headers: MCP_HEADERS });
};

export const GET: RequestHandler = async ({ request, params, getClientAddress }) => {
	const rate = consumeRateLimit(getClientAddress as (() => string) | undefined);
	if (!rate.allowed) return rateLimitedResponse(rate.retryAfterSeconds);

	const workspace = await resolveWorkspace(params.workspace);
	if (!workspace) return notFoundResponse();

	const accept = request.headers.get('accept') ?? '';
	const transportHeaders = { ...MCP_HEADERS, Vary: 'Accept, Cookie' };
	if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
		// Stateless endpoint: no server-initiated SSE stream to resume.
		return new Response('SSE stream not offered on stateless public MCP endpoint; use POST', {
			status: 405,
			headers: { ...transportHeaders, Allow: 'POST, OPTIONS' }
		});
	}

	return json(
		{
			name: 'lolobase-public-mcp',
			protocolVersion: MCP_PROTOCOL_VERSION,
			transport: 'streamable-http',
			workspace: workspace.slug,
			readOnly: true,
			tools: PUBLIC_MCP_TOOLS.map((tool) => tool.name)
		},
		{ headers: transportHeaders }
	);
};

export const POST: RequestHandler = async ({ request, params, getClientAddress }) => {
	const rate = consumeRateLimit(getClientAddress as (() => string) | undefined);
	if (!rate.allowed) return rateLimitedResponse(rate.retryAfterSeconds);

	const workspace = await resolveWorkspace(params.workspace);
	if (!workspace) return notFoundResponse();

	const limits = resolveMcpRouteLimits();
	const payloadResult = await readMcpJsonRpcPayload(request, limits, MCP_HEADERS);
	if (!payloadResult.ok) return payloadResult.response;

	return dispatchMcpJsonRpcPayload(
		payloadResult.payload,
		limits,
		(entry) =>
			handlePublicMcpRpcMessage(
				{ workspaceSlug: workspace.slug, userAgent: request.headers.get('user-agent') },
				entry
			),
		MCP_HEADERS
	);
};

export const DELETE: RequestHandler = async () => {
	return new Response('Method not allowed', {
		status: 405,
		headers: { ...MCP_HEADERS, Allow: 'GET, POST, OPTIONS' }
	});
};
