import { createHash } from 'node:crypto';
import { resolvePublicCopyMarkdownLimits } from '../config/public-copy-markdown-config.js';
import { resolvePublicSearchLimits } from '../config/public-search-config.js';
import { SlidingWindowRateLimiter } from './rate-limit.js';

const ROUTE_RATE_WINDOW_MS = 60_000;
const ROUTE_MAX_REQUESTS = 60;
const ROUTE_MAX_BUCKETS = 500;

export const krokiRateLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: ROUTE_MAX_REQUESTS,
	maxBuckets: ROUTE_MAX_BUCKETS
});

export const publicAssetRateLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: ROUTE_MAX_REQUESTS,
	maxBuckets: ROUTE_MAX_BUCKETS
});

export const readerPreRateLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 60,
	maxBuckets: 2000
});

export const readerAskRateLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 20,
	maxBuckets: 1000
});

export const readerHandoffRateLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 10,
	maxBuckets: 1000
});

export const githubWebhookRateLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 120,
	maxBuckets: 1000
});

function envPositiveInt(name: string, fallback: number): number {
	const raw = process.env[name]?.trim();
	if (!raw) return fallback;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export interface McpRouteLimits {
	maxBodyBytes: number;
	maxBatchItems: number;
	maxBatchConcurrency: number;
	tokenRateLimitPerMinute: number;
	ipRateLimitPerMinute: number;
}

/** Env-configurable MCP hardening thresholds (D-20261223-07 defaults). */
export function resolveMcpRouteLimits(): McpRouteLimits {
	return {
		maxBodyBytes: envPositiveInt('MCP_MAX_BODY_BYTES', 1_048_576),
		maxBatchItems: envPositiveInt('MCP_MAX_BATCH_ITEMS', 20),
		maxBatchConcurrency: envPositiveInt('MCP_MAX_BATCH_CONCURRENCY', 4),
		tokenRateLimitPerMinute: envPositiveInt('MCP_TOKEN_RATE_LIMIT_PER_MIN', 120),
		ipRateLimitPerMinute: envPositiveInt('MCP_IP_RATE_LIMIT_PER_MIN', 60)
	};
}

let mcpTokenLimiterKey = '';
let mcpTokenLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 120,
	maxBuckets: 2000
});
let mcpIpLimiterKey = '';
let mcpIpLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 60,
	maxBuckets: 4000
});

export function getMcpTokenRateLimiter(): SlidingWindowRateLimiter {
	const maxRequests = resolveMcpRouteLimits().tokenRateLimitPerMinute;
	const key = `token:${maxRequests}`;
	if (key !== mcpTokenLimiterKey) {
		mcpTokenLimiter = new SlidingWindowRateLimiter({
			windowMs: ROUTE_RATE_WINDOW_MS,
			maxRequests,
			maxBuckets: 2000
		});
		mcpTokenLimiterKey = key;
	}
	return mcpTokenLimiter;
}

export function getMcpIpRateLimiter(): SlidingWindowRateLimiter {
	const maxRequests = resolveMcpRouteLimits().ipRateLimitPerMinute;
	const key = `ip:${maxRequests}`;
	if (key !== mcpIpLimiterKey) {
		mcpIpLimiter = new SlidingWindowRateLimiter({
			windowMs: ROUTE_RATE_WINDOW_MS,
			maxRequests,
			maxBuckets: 4000
		});
		mcpIpLimiterKey = key;
	}
	return mcpIpLimiter;
}

/**
 * Anonymous rate-limit buckets are keyed on a SHA-256 hash of the client
 * address: raw IPs are never stored in limiter state, logs, or events.
 */
export function hashClientAddress(rawAddress: string): string {
	const trimmed = rawAddress.trim();
	if (!trimmed) return 'shared';
	return createHash('sha256').update(trimmed).digest('hex').slice(0, 32);
}

let searchAnonLimiterKey = '';
let searchAnonLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 60,
	maxBuckets: 4000
});
let searchUserLimiterKey = '';
let searchUserLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 120,
	maxBuckets: 4000
});

export function getPublicSearchAnonRateLimiter(): SlidingWindowRateLimiter {
	const maxRequests = resolvePublicSearchLimits().anonymousRequestsPerMinute;
	const key = `anon:${maxRequests}`;
	if (key !== searchAnonLimiterKey) {
		searchAnonLimiter = new SlidingWindowRateLimiter({
			windowMs: ROUTE_RATE_WINDOW_MS,
			maxRequests,
			maxBuckets: 4000
		});
		searchAnonLimiterKey = key;
	}
	return searchAnonLimiter;
}

export function getPublicSearchUserRateLimiter(): SlidingWindowRateLimiter {
	const maxRequests = resolvePublicSearchLimits().authenticatedRequestsPerMinute;
	const key = `user:${maxRequests}`;
	if (key !== searchUserLimiterKey) {
		searchUserLimiter = new SlidingWindowRateLimiter({
			windowMs: ROUTE_RATE_WINDOW_MS,
			maxRequests,
			maxBuckets: 4000
		});
		searchUserLimiterKey = key;
	}
	return searchUserLimiter;
}

let copyMarkdownLimiterKey = '';
let copyMarkdownLimiter = new SlidingWindowRateLimiter({
	windowMs: ROUTE_RATE_WINDOW_MS,
	maxRequests: 30,
	maxBuckets: 4000
});

/** Hashed-IP bucket limiter for copy-markdown tracking (AMB-P1-7 default 30/min). */
export function getCopyMarkdownRateLimiter(): SlidingWindowRateLimiter {
	const maxRequests = resolvePublicCopyMarkdownLimits().requestsPerMinute;
	const key = `copy-markdown:${maxRequests}`;
	if (key !== copyMarkdownLimiterKey) {
		copyMarkdownLimiter = new SlidingWindowRateLimiter({
			windowMs: ROUTE_RATE_WINDOW_MS,
			maxRequests,
			maxBuckets: 4000
		});
		copyMarkdownLimiterKey = key;
	}
	return copyMarkdownLimiter;
}

export function resetRouteRateLimitsForTests(): void {
	krokiRateLimiter.clear();
	publicAssetRateLimiter.clear();
	readerPreRateLimiter.clear();
	readerAskRateLimiter.clear();
	readerHandoffRateLimiter.clear();
	githubWebhookRateLimiter.clear();
	mcpTokenLimiter.clear();
	mcpIpLimiter.clear();
	mcpTokenLimiterKey = '';
	mcpIpLimiterKey = '';
	searchAnonLimiter.clear();
	searchUserLimiter.clear();
	searchAnonLimiterKey = '';
	searchUserLimiterKey = '';
	copyMarkdownLimiter.clear();
	copyMarkdownLimiterKey = '';
}
