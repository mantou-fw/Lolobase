import { describe, expect, it } from 'vitest';
import { BoundedLruCache } from './cache.js';
import { SlidingWindowRateLimiter } from './rate-limit.js';

describe('bounded LRU cache and sliding-window rate limiter', () => {
	it('enforces entry count, byte budget, LRU recency and prune', () => {
		const cache = new BoundedLruCache<string, string>(2, 10, (value) => value.length);
		cache.set('a', '1234');
		cache.set('b', '5678');
		expect(cache.get('a')).toBe('1234');
		// 'b' is now least-recently-used; inserting 'c' evicts it.
		cache.set('c', '90');
		expect(cache.get('a')).toBe('1234');
		expect(cache.get('b')).toBeUndefined();
		expect(cache.get('c')).toBe('90');
		// Byte budget evicts LRU entry ('a' after reading c? a is older than c).
		cache.set('d', '1234567890');
		expect(cache.bytes).toBeLessThanOrEqual(10);
		expect(cache.get('d')).toBe('1234567890');
		expect(cache.get('c')).toBeUndefined();
		// Oversized values are ignored and do not evict existing entries.
		cache.set('huge', 'x'.repeat(20));
		expect(cache.get('huge')).toBeUndefined();
		expect(cache.get('d')).toBe('1234567890');
		cache.set('e', '12');
		expect(cache.prune((value) => value === '12')).toBe(1);
		expect(cache.get('e')).toBeUndefined();
	});

	it('limits requests, computes remaining Retry-After, refreshes recency and never evicts active clients', () => {
		const limiter = new SlidingWindowRateLimiter({
			windowMs: 60_000,
			maxRequests: 60,
			maxBuckets: 500
		});
		const base = 1_000_000;
		for (let index = 0; index < 60; index += 1) {
			expect(limiter.consume('active-client', base).allowed).toBe(true);
		}
		const initialLimited = limiter.consume('active-client', base);
		expect(initialLimited.allowed).toBe(false);
		expect(initialLimited.retryAfterSeconds).toBe(60);
		expect(limiter.consume('active-client', base + 30_000).retryAfterSeconds).toBe(30);

		// Fill the remaining bucket slots and attempt many more keys; active-client
		// must remain tracked and still limited afterwards.
		for (let index = 0; index < 499; index += 1) {
			expect(limiter.consume(`client-${index}`, base + 30_000).allowed).toBe(true);
		}
		for (let index = 0; index < 100; index += 1) {
			const rejected = limiter.consume(`overflow-${index}`, base + 30_000);
			expect(rejected.allowed).toBe(false);
		}
		expect(limiter.size).toBe(500);
		const stillLimited = limiter.consume('active-client', base + 30_000);
		expect(stillLimited.allowed).toBe(false);
		expect(stillLimited.retryAfterSeconds).toBe(30);

		// After the window expires active-client is allowed again.
		expect(limiter.consume('active-client', base + 61_000).allowed).toBe(true);
	});
});
