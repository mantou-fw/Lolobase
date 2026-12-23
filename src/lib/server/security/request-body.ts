export type LimitedBytesResult =
	| { ok: true; bytes: Uint8Array }
	| { ok: false; status: 400 | 413; error: string };

/** Read raw request body bytes with a hard streaming cap before buffering beyond maxBytes. */
export async function readLimitedBytes(
	request: Request,
	maxBytes: number
): Promise<LimitedBytesResult> {
	const contentLength = Number.parseInt(request.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		return { ok: false, status: 413, error: 'Request payload too large' };
	}
	if (!request.body) {
		return { ok: true, bytes: new Uint8Array(0) };
	}
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined);
				return { ok: false, status: 413, error: 'Request payload too large' };
			}
			chunks.push(value);
		}
	} catch {
		return { ok: false, status: 400, error: 'Unable to read request body' };
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { ok: true, bytes: combined };
}

export type LimitedJsonBodyResult =
	| { ok: true; value: unknown }
	| { ok: false; status: 400 | 413; error: string };

/** Read a JSON request body with a hard byte limit (content-length + streamed check). */
export function hasJsonContentType(request: Request): boolean {
	const header = request.headers.get('content-type') ?? '';
	const mediaType = header.split(';')[0]?.trim().toLowerCase() ?? '';
	return mediaType === 'application/json';
}

export async function readLimitedJsonBody(
	request: Request,
	maxBytes: number
): Promise<LimitedJsonBodyResult> {
	const contentLength = Number.parseInt(request.headers.get('content-length') ?? '', 10);
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		return { ok: false, status: 413, error: 'Request payload too large' };
	}
	if (!request.body) {
		return { ok: false, status: 400, error: 'Invalid JSON payload' };
	}
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined);
				return { ok: false, status: 413, error: 'Request payload too large' };
			}
			chunks.push(value);
		}
	} catch {
		return { ok: false, status: 400, error: 'Unable to read request body' };
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	let value: unknown;
	try {
		value = JSON.parse(new TextDecoder().decode(combined));
	} catch {
		return { ok: false, status: 400, error: 'Invalid JSON payload' };
	}
	return { ok: true, value };
}
