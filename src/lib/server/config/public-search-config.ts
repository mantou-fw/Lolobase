/** Env-configurable limits for public hybrid search (AMB-P1-6). */

export interface PublicSearchLimits {
	/** Anonymous requests per minute per hashed-IP bucket (default 60). */
	anonymousRequestsPerMinute: number;
	/** Authenticated requests per minute per user (default 120). */
	authenticatedRequestsPerMinute: number;
	/** Maximum accepted `q` length in characters (default 256, HTTP 400 above). */
	maxQueryChars: number;
	/** Default page size when `limit` is omitted/invalid (default 20). */
	defaultLimit: number;
	/** Hard cap for `limit` (default 50). */
	maxLimit: number;
	/** Shared CacheStore TTL for anonymous results (30–60s, default 45s). */
	cacheTtlMs: number;
}

export type SearchEnvSource = Record<string, string | undefined>;

export const PUBLIC_SEARCH_CACHE_TTL_MIN_MS = 30_000;
export const PUBLIC_SEARCH_CACHE_TTL_MAX_MS = 60_000;
export const PUBLIC_SEARCH_CACHE_TTL_DEFAULT_MS = 45_000;

function positiveInt(value: string | undefined, fallback: number, max: number): number {
	const parsed = Number.parseInt(value?.trim() ?? '', 10);
	if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) return fallback;
	return parsed;
}

export function resolvePublicSearchLimits(
	env: SearchEnvSource = process.env
): PublicSearchLimits {
	const ttl = positiveInt(
		env.SEARCH_CACHE_TTL_MS,
		PUBLIC_SEARCH_CACHE_TTL_DEFAULT_MS,
		Number.MAX_SAFE_INTEGER
	);
	return {
		anonymousRequestsPerMinute: positiveInt(env.SEARCH_RATE_LIMIT_ANON_PER_MIN, 60, 100_000),
		authenticatedRequestsPerMinute: positiveInt(
			env.SEARCH_RATE_LIMIT_USER_PER_MIN,
			120,
			100_000
		),
		maxQueryChars: positiveInt(env.SEARCH_MAX_QUERY_CHARS, 256, 4096),
		defaultLimit: positiveInt(env.SEARCH_DEFAULT_LIMIT, 20, 50),
		maxLimit: positiveInt(env.SEARCH_MAX_LIMIT, 50, 100),
		cacheTtlMs: Math.min(
			Math.max(ttl, PUBLIC_SEARCH_CACHE_TTL_MIN_MS),
			PUBLIC_SEARCH_CACHE_TTL_MAX_MS
		)
	};
}

/** Collapse whitespace and trim; never returns null so empty queries are explicit. */
export function normalizePublicSearchQuery(raw: unknown): string {
	if (typeof raw !== 'string') return '';
	return raw.replace(/\s+/g, ' ').trim();
}

/** Validate/clamp `limit` to 1..maxLimit (default when absent or non-numeric). */
export function clampPublicSearchLimit(
	raw: unknown,
	limits: PublicSearchLimits = resolvePublicSearchLimits()
): number {
	const parsed =
		typeof raw === 'number'
			? raw
			: typeof raw === 'string' && raw.trim() !== ''
				? Number.parseInt(raw, 10)
				: Number.NaN;
	if (!Number.isFinite(parsed)) return Math.min(limits.defaultLimit, limits.maxLimit);
	return Math.min(Math.max(Math.floor(parsed), 1), limits.maxLimit);
}
