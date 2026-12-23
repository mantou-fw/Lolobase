export interface RateLimitResult {
	allowed: boolean;
	retryAfterSeconds: number;
}

export interface SlidingWindowRateLimiterOptions {
	windowMs: number;
	maxRequests: number;
	maxBuckets: number;
}

/**
 * In-memory sliding-window limiter with true LRU recency updates and a hard
 * bucket cap that refuses new active keys instead of evicting still-active
 * clients (which would silently reset their quota).
 */
export class SlidingWindowRateLimiter {
	private buckets = new Map<string, number[]>();
	private readonly options: SlidingWindowRateLimiterOptions;

	constructor(options: SlidingWindowRateLimiterOptions) {
		this.options = options;
	}

	private pruneExpired(now: number): void {
		for (const [key, hits] of this.buckets) {
			if (hits.every((hit) => now - hit >= this.options.windowMs)) {
				this.buckets.delete(key);
			}
		}
	}

	consume(key: string, now: number = Date.now()): RateLimitResult {
		this.pruneExpired(now);
		const existing = this.buckets.get(key);
		if (!existing && this.buckets.size >= this.options.maxBuckets) {
			return {
				allowed: false,
				retryAfterSeconds: Math.max(1, Math.ceil(this.options.windowMs / 1000))
			};
		}
		const hits = (existing ?? []).filter((hit) => now - hit < this.options.windowMs);
		if (hits.length >= this.options.maxRequests) {
			const oldest = hits[0] ?? now;
			const retryAfterMs = Math.max(1, oldest + this.options.windowMs - now);
			this.buckets.delete(key);
			this.buckets.set(key, hits);
			return {
				allowed: false,
				retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000))
			};
		}
		hits.push(now);
		this.buckets.delete(key);
		this.buckets.set(key, hits);
		return { allowed: true, retryAfterSeconds: 0 };
	}

	clear(): void {
		this.buckets.clear();
	}

	get size(): number {
		return this.buckets.size;
	}
}
