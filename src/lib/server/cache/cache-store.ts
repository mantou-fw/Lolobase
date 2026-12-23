import Redis from 'ioredis';
import { BoundedLruCache } from '../security/cache.js';

export interface CacheEntryMeta {
	expiresAt: number;
	value: unknown;
}

export interface CacheMetricsSnapshot {
	hits: number;
	l1Hits: number;
	l2Hits: number;
	misses: number;
	sets: number;
	errors: number;
	computeCount: number;
	computeDurationMs: number;
	computeAvgMs: number;
	singleFlightCoalesced: number;
	l1Entries: number;
	l1Bytes: number;
	l1MaxEntries: number;
	l1MaxBytes: number;
	l2Enabled: boolean;
	l2Healthy: boolean;
}

interface CacheMetrics {
	hits: number;
	l1Hits: number;
	l2Hits: number;
	misses: number;
	sets: number;
	errors: number;
	computeCount: number;
	computeDurationMs: number;
	singleFlightCoalesced: number;
}

interface CacheState {
	l1: BoundedLruCache<string, CacheEntryMeta>;
	redis: Redis | null;
	redisUrl: string;
	redisDownUntil: number;
	metrics: CacheMetrics;
	ttlMs: number;
}

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const L1_MAX_ENTRIES = 1000;
const L1_MAX_BYTES = 16 * 1024 * 1024;
const REDIS_DOWN_BACKOFF_MS = 1500;
const GLOBAL_CACHE_KEY = '__lolobaseCacheStore' as const;
const singleFlight = new Map<string, Promise<unknown>>();

function estimateBytes(value: unknown): number {
	try {
		if (typeof value === 'string') return value.length * 2 + 64;
		return JSON.stringify(value)?.length * 2 + 128 || 128;
	} catch {
		return 1024;
	}
}

function resolveRedisUrl(): string {
	return (
		process.env.REDIS_URL?.trim() ||
		process.env.CACHE_REDIS_URL?.trim() ||
		''
	);
}

function createMetrics(): CacheMetrics {
	return {
		hits: 0,
		l1Hits: 0,
		l2Hits: 0,
		misses: 0,
		sets: 0,
		errors: 0,
		computeCount: 0,
		computeDurationMs: 0,
		singleFlightCoalesced: 0
	};
}

function createState(): CacheState {
	return {
		l1: new BoundedLruCache<string, CacheEntryMeta>(
			L1_MAX_ENTRIES,
			L1_MAX_BYTES,
			(entry) => estimateBytes(entry.value)
		),
		redis: null,
		redisUrl: resolveRedisUrl(),
		redisDownUntil: 0,
		metrics: createMetrics(),
		ttlMs: DEFAULT_TTL_MS
	};
}

function getCacheState(): CacheState {
	const store = globalThis as Record<string, unknown>;
	const existing = store[GLOBAL_CACHE_KEY] as CacheState | undefined;
	if (!existing) {
		const created = createState();
		store[GLOBAL_CACHE_KEY] = created;
		return created;
	}
	// Tests/runtime may switch REDIS_URL; discard stale clients when URL changes.
	if (existing.redisUrl !== resolveRedisUrl()) {
		try {
			existing.redis?.disconnect();
		} catch {
			// ignore disconnect failures
		}
		const reset = createState();
		store[GLOBAL_CACHE_KEY] = reset;
		return reset;
	}
	return existing;
}

function markRedisDown(state: CacheState): void {
	state.redisDownUntil = Date.now() + REDIS_DOWN_BACKOFF_MS;
	state.metrics.errors += 1;
}

async function getRedisClient(state: CacheState): Promise<Redis | null> {
	const url = state.redisUrl;
	if (!url) return null;
	if (Date.now() < state.redisDownUntil) return null;
	if (!state.redis) {
		try {
			const client = new Redis(url, {
				lazyConnect: true,
				enableOfflineQueue: false,
				maxRetriesPerRequest: 1,
				connectTimeout: 500,
				commandTimeout: 500,
				retryStrategy: () => null,
				keyPrefix: 'lolobase:cache:'
			});
			client.on('error', () => {
				// Error events are handled via command try/catch; never crash the process.
			});
			state.redis = client;
		} catch {
			markRedisDown(state);
			return null;
		}
	}
	const client = state.redis;
	if (client.status === 'wait') {
		try {
			await client.connect();
		} catch {
			markRedisDown(state);
			return null;
		}
	} else if (client.status === 'end' || client.status === 'close') {
		markRedisDown(state);
		return null;
	}
	if (client.status !== 'ready' && client.status !== 'connect') {
		markRedisDown(state);
		return null;
	}
	return client;
}

/** Read a cache key through L1 -> optional Redis L2, swallowing L2 failures. */
export async function cacheGet<T>(key: string): Promise<T | null> {
	const state = getCacheState();
	const now = Date.now();
	const local = state.l1.get(key);
	if (local && local.expiresAt > now) {
		state.metrics.hits += 1;
		state.metrics.l1Hits += 1;
		return local.value as T;
	}
	if (local) state.l1.delete(key);

	const redis = await getRedisClient(state);
	if (redis) {
		try {
			const raw = await redis.get(key);
			if (raw !== null && raw !== undefined) {
				const parsed = JSON.parse(raw) as unknown;
				const ttlMs = Math.max(1000, state.ttlMs);
				state.l1.set(key, { value: parsed, expiresAt: Date.now() + ttlMs });
				state.metrics.hits += 1;
				state.metrics.l2Hits += 1;
				return parsed as T;
			}
		} catch {
			markRedisDown(state);
		}
	}
	state.metrics.misses += 1;
	return null;
}

/** Write a cache key to L1 and optional Redis L2 (best-effort; never throws on L2 outage). */
export async function cacheSet<T>(key: string, value: T, ttlMs: number = DEFAULT_TTL_MS): Promise<void> {
	const state = getCacheState();
	const effectiveTtl = Math.max(1000, Math.floor(ttlMs));
	state.ttlMs = effectiveTtl;
	state.l1.set(key, { value, expiresAt: Date.now() + effectiveTtl });
	state.metrics.sets += 1;
	const redis = await getRedisClient(state);
	if (!redis) return;
	try {
		await redis.set(key, JSON.stringify(value), 'PX', effectiveTtl);
	} catch {
		markRedisDown(state);
	}
}

export async function cacheDelete(key: string): Promise<void> {
	const state = getCacheState();
	state.l1.delete(key);
	const redis = await getRedisClient(state);
	if (!redis) return;
	try {
		await redis.del(key);
	} catch {
		markRedisDown(state);
	}
}

/**
 * Cache-aside helper with in-process single-flight: concurrent misses for the
 * same key compute only once.
 */
export async function cacheGetOrSet<T>(
	key: string,
	ttlMs: number,
	compute: () => Promise<T>
): Promise<T> {
	const existing = singleFlight.get(key);
	if (existing) {
		getCacheState().metrics.singleFlightCoalesced += 1;
		return existing as Promise<T>;
	}
	const promise = (async () => {
		const cached = await cacheGet<T>(key);
		if (cached !== null && cached !== undefined) return cached;
		const started = Date.now();
		const value = await compute();
		const state = getCacheState();
		state.metrics.computeCount += 1;
		state.metrics.computeDurationMs += Date.now() - started;
		await cacheSet(key, value, ttlMs);
		return value;
	})();
	singleFlight.set(key, promise);
	try {
		return await promise;
	} finally {
		if (singleFlight.get(key) === promise) singleFlight.delete(key);
	}
}

export function buildCacheKey(parts: Array<string | number | null | undefined>): string {
	return parts
		.filter((part) => part !== null && part !== undefined)
		.map((part) => encodeURIComponent(String(part)))
		.join(':');
}

export function getCacheMetrics(): CacheMetricsSnapshot {
	const state = getCacheState();
	const metrics = state.metrics;
	let l2Healthy = false;
	if (state.redisUrl) {
		const redis = state.redis;
		l2Healthy =
			Boolean(redis) &&
			(redis!.status === 'ready' || redis!.status === 'connect') &&
			Date.now() >= state.redisDownUntil;
	}
	return {
		hits: metrics.hits,
		l1Hits: metrics.l1Hits,
		l2Hits: metrics.l2Hits,
		misses: metrics.misses,
		sets: metrics.sets,
		errors: metrics.errors,
		computeCount: metrics.computeCount,
		computeDurationMs: metrics.computeDurationMs,
		computeAvgMs:
			metrics.computeCount > 0 ? metrics.computeDurationMs / metrics.computeCount : 0,
		singleFlightCoalesced: metrics.singleFlightCoalesced,
		l1Entries: state.l1.size,
		l1Bytes: state.l1.bytes,
		l1MaxEntries: L1_MAX_ENTRIES,
		l1MaxBytes: L1_MAX_BYTES,
		l2Enabled: Boolean(state.redisUrl),
		l2Healthy
	};
}

export function resetCacheMetricsForTests(): void {
	getCacheState().metrics = createMetrics();
}

/** Clear in-memory L1 + disconnect Redis (metrics/state reset for tests). */
export function resetCacheStoreForTests(): void {
	const store = globalThis as Record<string, unknown>;
	const existing = store[GLOBAL_CACHE_KEY] as CacheState | undefined;
	try {
		existing?.redis?.disconnect();
	} catch {
		// ignore
	}
	singleFlight.clear();
	store[GLOBAL_CACHE_KEY] = createState();
}

/** Clear only L1 (simulates a fresh instance/L1-only node while Redis L2 persists). */
export function clearL1CacheForTests(): void {
	getCacheState().l1.clear();
}

export async function shutdownCacheStore(): Promise<void> {
	const store = globalThis as Record<string, unknown>;
	const existing = store[GLOBAL_CACHE_KEY] as CacheState | undefined;
	if (!existing?.redis) return;
	try {
		existing.redis.disconnect();
	} catch {
		// ignore
	}
	existing.redis = null;
}
