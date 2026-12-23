import type { RequestHandler } from '@sveltejs/kit';
import { getPool } from '#lib/server/db/client.js';

const DB_CHECK_TIMEOUT_MS = 2_000;

async function isDatabaseReachable(): Promise<boolean> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			getPool().query('SELECT 1'),
			new Promise<never>((_resolve, reject) => {
				timeout = setTimeout(() => reject(new Error('database health check timed out')), DB_CHECK_TIMEOUT_MS);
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
	const healthy = await isDatabaseReachable();
	return new Response(JSON.stringify({ status: healthy ? 'ok' : 'degraded' }), {
		status: healthy ? 200 : 503,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store'
		}
	});
};
