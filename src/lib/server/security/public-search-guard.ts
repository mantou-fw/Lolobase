import type { RateLimitResult } from './rate-limit.js';
import {
	getPublicSearchAnonRateLimiter,
	getPublicSearchUserRateLimiter,
	hashClientAddress
} from './route-limits.js';

export interface PublicSearchClientGuard {
	authenticated: boolean;
	/** Hashed bucket identifier used for limiter state; never a raw IP. */
	bucket: string;
	consume(scope: string): RateLimitResult;
}

function safeClientAddress(getClientAddress?: (() => string) | undefined): string {
	try {
		return (typeof getClientAddress === 'function' ? getClientAddress() : '')?.trim() || 'shared';
	} catch {
		return 'shared';
	}
}

/**
 * Resolves the rate-limit identity for public search requests: user id for
 * authenticated callers (120/min default), SHA-256 hashed client address for
 * anonymous callers (60/min default). Raw IPs never leave this function.
 */
export function resolvePublicSearchClientGuard(input: {
	userId?: string | null;
	getClientAddress?: (() => string) | undefined;
}): PublicSearchClientGuard {
	const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
	if (userId) {
		return {
			authenticated: true,
			bucket: `user:${userId}`,
			consume: (scope: string) =>
				getPublicSearchUserRateLimiter().consume(`${scope}:user:${userId}`)
		};
	}
	const hashed = hashClientAddress(safeClientAddress(input.getClientAddress));
	return {
		authenticated: false,
		bucket: `ip:${hashed}`,
		consume: (scope: string) => getPublicSearchAnonRateLimiter().consume(`${scope}:ip:${hashed}`)
	};
}
