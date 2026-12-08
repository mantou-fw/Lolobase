import { json, type RequestHandler } from '@sveltejs/kit';
import { handleMcpRpcMessage, MCP_PROTOCOL_VERSION } from '#lib/server/mcp/protocol.js';
import { authenticateMcpBearerToken } from '#lib/server/services/mcp-token.service.js';

const MCP_HEADERS: Record<string, string> = {
	'Cache-Control': 'no-store',
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
	'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version'
};

function unauthorizedResponse(status: 401 | 403, message: string): Response {
	return json(
		{
			error: message
		},
		{
			status,
			headers: {
				...MCP_HEADERS,
				'WWW-Authenticate': 'Bearer realm="wiki-kb-mcp"'
			}
		}
	);
}

export const OPTIONS: RequestHandler = async () => {
	return new Response(null, { status: 204, headers: MCP_HEADERS });
};

export const GET: RequestHandler = async ({ request }) => {
	const auth = await authenticateMcpBearerToken(request.headers.get('authorization'));
	if (!auth.ok) {
		return unauthorizedResponse(auth.status, auth.message);
	}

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

export const POST: RequestHandler = async ({ request }) => {
	const auth = await authenticateMcpBearerToken(request.headers.get('authorization'));
	if (!auth.ok) {
		return unauthorizedResponse(auth.status, auth.message);
	}

	let payload: unknown;
	try {
		payload = await request.json();
	} catch {
		return json(
			{
				jsonrpc: '2.0',
				id: null,
				error: { code: -32700, message: 'Parse error: invalid JSON payload' }
			},
			{ status: 400, headers: MCP_HEADERS }
		);
	}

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
		const responses = (
			await Promise.all(payload.map((entry) => handleMcpRpcMessage(auth.context, entry)))
		).filter((entry): entry is NonNullable<typeof entry> => entry !== null);

		if (responses.length === 0) {
			return new Response(null, { status: 202, headers: MCP_HEADERS });
		}
		return json(responses, { headers: MCP_HEADERS });
	}

	const response = await handleMcpRpcMessage(auth.context, payload);
	if (response === null) {
		return new Response(null, { status: 202, headers: MCP_HEADERS });
	}

	return json(response, { headers: MCP_HEADERS });
};

export const DELETE: RequestHandler = async ({ request }) => {
	const auth = await authenticateMcpBearerToken(request.headers.get('authorization'));
	if (!auth.ok) {
		return unauthorizedResponse(auth.status, auth.message);
	}
	return new Response(null, { status: 204, headers: MCP_HEADERS });
};
