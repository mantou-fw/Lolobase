import { AsyncLocalStorage } from 'node:async_hooks';

const requestCacheStorage = new AsyncLocalStorage<Map<string, unknown>>();

/** Runs a SvelteKit request inside a request-scoped memo map (never shared across requests). */
export function runWithRequestCache<T>(fn: () => Promise<T>): Promise<T> {
	return requestCacheStorage.run(new Map<string, unknown>(), fn);
}

export function getRequestCached<T>(key: string, compute: () => Promise<T>): Promise<T> {
	const map = requestCacheStorage.getStore();
	if (!map) return compute();
	if (map.has(key)) return map.get(key) as Promise<T>;
	const promise = Promise.resolve().then(compute);
	map.set(key, promise);
	return promise;
}

export function clearRequestCacheForTests(): void {
	const map = requestCacheStorage.getStore();
	map?.clear();
}
