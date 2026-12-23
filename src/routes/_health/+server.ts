import type { RequestHandler } from '@sveltejs/kit';
import { bootstrapDb } from '#lib/server/db/bootstrap.js';
import { getPool } from '#lib/server/db/client.js';

// Kept slightly below the 4s healthcheck fetch timeout and 5s healthcheck timeout
// so callers receive a clean 503 response before the probe itself aborts.
const READINESS_TIMEOUT_MS = 3_500;

async function isDatabaseReady(): Promise<boolean> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			(async () => {
				// Idempotent and memoized once bootstrapped; concurrent probes share the
				// same in-flight run, and failed runs clear their promise so probes retry.
				await bootstrapDb();
				await getPool().query('SELECT 1');
			})(),
			new Promise<never>((_resolve, reject) => {
				timeout = setTimeout(() => reject(new Error('database readiness check timed out')), READINESS_TIMEOUT_MS);
			})
		]);
		return true;
	} catch {
		return false;
	} finally {
		if (timeout) clearTimeout(timeout);
	}
}

export const GET: RequestHandler = async () => {
	const ready = await isDatabaseReady();
	return new Response(JSON.stringify({ status: ready ? 'ok' : 'degraded' }), {
		status: ready ? 200 : 503,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store'
		}
	});
};
