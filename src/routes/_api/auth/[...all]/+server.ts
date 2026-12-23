import { bootstrapDb } from '#lib/server/db/bootstrap.js';
import { getBetterAuth } from '#lib/server/auth.js';
import type { RequestHandler } from './$types';

async function handleAuthRequest({ request }: Parameters<RequestHandler>[0]): Promise<Response> {
	await bootstrapDb();
	return getBetterAuth().handler(request);
}

export const GET: RequestHandler = handleAuthRequest;
export const POST: RequestHandler = handleAuthRequest;
