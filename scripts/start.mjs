process.env.HOST ??= '127.0.0.1';
process.env.PORT ??= '3000';
process.env.ORIGIN ??= `http://${process.env.HOST}:${process.env.PORT}`;
// Adapter-node defaults BODY_SIZE_LIMIT to 512K, which blocks legitimate uploads
// up to the 15 MB asset cap. Keep headroom for multipart overhead.
process.env.BODY_SIZE_LIMIT ??= '20M';

const mod = await import('../build/index.js');

// SvelteKit's CSRF guard rejects origin-less DELETE requests before route
// handlers run (403). Public anonymous MCP is contractually read-only and must
// answer 405 Method Not Allowed with Allow (D-20261223-09 AMB-P1-2); intercept
// that exact route/method before the SvelteKit handler without relaxing the
// global CSRF policy for any other route.
const nodeServer = mod.server;
const originalRequestListeners = nodeServer?.listeners?.('request') ?? [];
if (nodeServer && originalRequestListeners.length > 0) {
	nodeServer.removeAllListeners('request');
	nodeServer.on('request', (request, response) => {
		try {
			const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
			if (request.method === 'DELETE' && /^\/w\/[^/]+\/mcp\/?$/.test(pathname)) {
				response.statusCode = 405;
				response.setHeader('Allow', 'GET, POST, OPTIONS');
				response.setHeader('Cache-Control', 'no-store');
				response.setHeader('Content-Type', 'text/plain; charset=utf-8');
				response.setHeader('X-Content-Type-Options', 'nosniff');
				response.end('Method not allowed');
				return;
			}
		} catch {
			// Fall through to the normal SvelteKit handler.
		}
		for (const listener of originalRequestListeners) {
			listener.call(nodeServer, request, response);
		}
	});
}

function gracefulShutdown(signal) {
	console.log(`Received ${signal}, shutting down Wiki KB...`);
	const forceTimer = setTimeout(() => process.exit(0), 1500);
	forceTimer.unref();
	try {
		mod.server?.server?.close(() => {
			clearTimeout(forceTimer);
			process.exit(0);
		});
	} catch {
		process.exit(0);
	}
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
