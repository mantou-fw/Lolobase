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

export function resetRouteRateLimitsForTests(): void {
	krokiRateLimiter.clear();
	publicAssetRateLimiter.clear();
	readerPreRateLimiter.clear();
	readerAskRateLimiter.clear();
	readerHandoffRateLimiter.clear();
	githubWebhookRateLimiter.clear();
}
