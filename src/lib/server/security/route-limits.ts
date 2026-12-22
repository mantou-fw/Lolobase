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

export function resetRouteRateLimitsForTests(): void {
	krokiRateLimiter.clear();
	publicAssetRateLimiter.clear();
}
