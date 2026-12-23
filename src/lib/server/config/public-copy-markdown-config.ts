/**
 * Env-configurable limits for the public `POST /w/{ws}/_api/copy-markdown`
 * tracking endpoint (E4.3.3 / AMB-P1-7). Defaults: 30 requests per minute per
 * hashed-IP bucket and a 4 KB request body cap.
 */
export interface PublicCopyMarkdownLimits {
	/** Requests per minute per hashed-IP bucket (default 30). */
	requestsPerMinute: number;
	/** Maximum accepted request body in bytes (default 4096). */
	maxBodyBytes: number;
}

export type CopyMarkdownEnvSource = Record<string, string | undefined>;

function positiveInt(value: string | undefined, fallback: number, max: number): number {
	const parsed = Number.parseInt(value?.trim() ?? '', 10);
	if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) return fallback;
	return parsed;
}

export function resolvePublicCopyMarkdownLimits(
	env: CopyMarkdownEnvSource = process.env
): PublicCopyMarkdownLimits {
	return {
		requestsPerMinute: positiveInt(env.COPY_MARKDOWN_RATE_LIMIT_PER_MIN, 30, 100_000),
		maxBodyBytes: positiveInt(env.COPY_MARKDOWN_MAX_BODY_BYTES, 4_096, 1_048_576)
	};
}
