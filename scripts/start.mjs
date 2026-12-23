process.env.HOST ??= '127.0.0.1';
process.env.PORT ??= '3000';
process.env.ORIGIN ??= `http://${process.env.HOST}:${process.env.PORT}`;
// Adapter-node defaults BODY_SIZE_LIMIT to 512K, which blocks legitimate uploads
// up to the 15 MB asset cap. Keep headroom for multipart overhead.
process.env.BODY_SIZE_LIMIT ??= '20M';

const mod = await import('../build/index.js');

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
