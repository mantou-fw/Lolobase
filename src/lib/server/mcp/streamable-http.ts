import { json } from '@sveltejs/kit';
import { readLimitedJsonBody } from '../security/request-body.js';
import type { McpRouteLimits } from '../security/route-limits.js';

export type McpRpcMessageHandler = (payload: unknown) => Promise<unknown | null>;

export type McpPayloadReadResult =
	| { ok: true; payload: unknown }
	| { ok: false; response: Response };

/**
 * Reads a bounded JSON-RPC payload shared by `/_mcp` and the anonymous public
 * `/w/{ws}/mcp` endpoint: oversize bodies map to HTTP 413 and invalid JSON to
 * HTTP 400, both with a JSON-RPC error envelope (never raw parser details).
 */
export async function readMcpJsonRpcPayload(
	request: Request,
	limits: Pick<McpRouteLimits, 'maxBodyBytes'>,
	headers: Record<string, string>
): Promise<McpPayloadReadResult> {
	const bodyResult = await readLimitedJsonBody(request, limits.maxBodyBytes);
	if (!bodyResult.ok) {
		const isTooLarge = bodyResult.status === 413;
		return {
			ok: false,
			response: json(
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
				{ status: bodyResult.status, headers }
			)
		};
	}
	return { ok: true, payload: bodyResult.value };
}

function invalidBatchResponse(message: string, headers: Record<string, string>): Response {
	return json(
		{ jsonrpc: '2.0', id: null, error: { code: -32600, message } },
		{ status: 400, headers }
	);
}

function internalErrorResponse(id: string | number | null, headers: Record<string, string>): Response {
	return json(
		{ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error' } },
		{ status: 200, headers }
	);
}

function entryId(entry: unknown): string | number | null {
	return entry && typeof entry === 'object' && 'id' in entry
		? ((entry as { id?: string | number | null }).id ?? null)
		: null;
}

/**
 * Streamable HTTP JSON-RPC dispatch shared by `/_mcp` and `/w/{ws}/mcp`:
 * batch cap (default 20 -> HTTP 400 / -32600), bounded concurrency worker pool
 * (default 4, never Promise.all over unbounded items), notifications -> 202,
 * and per-entry error isolation that never leaks internal error messages.
 */
export async function dispatchMcpJsonRpcPayload(
	payload: unknown,
	limits: Pick<McpRouteLimits, 'maxBatchItems' | 'maxBatchConcurrency'>,
	handleMessage: McpRpcMessageHandler,
	headers: Record<string, string>
): Promise<Response> {
	if (Array.isArray(payload)) {
		if (payload.length === 0) {
			return invalidBatchResponse('Invalid Request: empty JSON-RPC batch', headers);
		}
		if (payload.length > limits.maxBatchItems) {
			return invalidBatchResponse(
				`Invalid Request: JSON-RPC batch exceeds maximum of ${limits.maxBatchItems} items`,
				headers
			);
		}
		const responses: unknown[] = new Array(payload.length).fill(null);
		const workerCount = Math.min(limits.maxBatchConcurrency, payload.length);
		let nextIndex = 0;
		const workers = Array.from({ length: workerCount }, async () => {
			for (;;) {
				const index = nextIndex;
				nextIndex += 1;
				if (index >= payload.length) break;
				const entry = payload[index];
				try {
					responses[index] = await handleMessage(entry);
				} catch {
					responses[index] = {
						jsonrpc: '2.0',
						id: entryId(entry),
						error: { code: -32603, message: 'Internal error' }
					};
				}
			}
		});
		await Promise.all(workers);
		const filtered = responses.filter((entry) => entry !== null);
		if (filtered.length === 0) {
			return new Response(null, { status: 202, headers });
		}
		return json(filtered, { headers });
	}

	let response: unknown;
	try {
		response = await handleMessage(payload);
	} catch {
		return internalErrorResponse(entryId(payload), headers);
	}
	if (response === null) {
		return new Response(null, { status: 202, headers });
	}
	return json(response, { headers });
}
