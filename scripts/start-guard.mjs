/**
 * Pre-SvelteKit guard for the anonymous public MCP transport (D-20261223-09
 * AMB-P1-2). SvelteKit's CSRF guard rejects origin-less DELETE requests before
 * route handlers run; this exact route/method must answer 405 with Allow
 * instead, without relaxing the global CSRF policy.
 */
/**
 * @param {string | undefined} method
 * @param {string | undefined} rawUrl
 */
export function shouldHandlePublicMcpDelete(method, rawUrl) {
	if (method !== 'DELETE') return false;
	try {
		const pathname = new URL(rawUrl ?? '/', 'http://localhost').pathname;
		return /^\/w\/[^/]+\/mcp\/?$/.test(pathname);
	} catch {
		return false;
	}
}

/**
 * @param {{ statusCode: number; setHeader: (name: string, value: string) => void; end: (chunk?: string) => void }} response
 */
export function sendPublicMcpMethodNotAllowed(response) {
	response.statusCode = 405;
	response.setHeader('Allow', 'GET, POST, OPTIONS');
	response.setHeader('Cache-Control', 'no-store');
	response.setHeader('Content-Type', 'text/plain; charset=utf-8');
	response.setHeader('X-Content-Type-Options', 'nosniff');
	response.end('Method not allowed');
}
