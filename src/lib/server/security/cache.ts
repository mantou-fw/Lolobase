interface CacheEntry<V> {
	value: V;
	bytes: number;
}

/** Simple bounded LRU cache enforcing both entry-count and approximate byte budgets. */
export class BoundedLruCache<K, V> {
	private entries = new Map<K, CacheEntry<V>>();
	private totalBytes = 0;
	private readonly maxEntries: number;
	private readonly maxBytes: number;
	private readonly sizeOf: (value: V) => number;

	constructor(maxEntries: number, maxBytes: number, sizeOf: (value: V) => number) {
		this.maxEntries = maxEntries;
		this.maxBytes = maxBytes;
		this.sizeOf = sizeOf;
	}

	get(key: K): V | undefined {
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.value;
	}

	set(key: K, value: V): void {
		if (this.maxEntries <= 0 || this.maxBytes <= 0) return;
		const bytes = Math.max(0, Math.ceil(this.sizeOf(value)));
		if (bytes > this.maxBytes) return;
		const existing = this.entries.get(key);
		if (existing) {
			this.totalBytes -= existing.bytes;
			this.entries.delete(key);
		}
		this.entries.set(key, { value, bytes });
		this.totalBytes += bytes;
		while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
			const oldestKey = this.entries.keys().next().value as K | undefined;
			if (oldestKey === undefined) break;
			const oldest = this.entries.get(oldestKey)!;
			this.entries.delete(oldestKey);
			this.totalBytes -= oldest.bytes;
		}
	}

	delete(key: K): boolean {
		const entry = this.entries.get(key);
		if (!entry) return false;
		this.entries.delete(key);
		this.totalBytes -= entry.bytes;
		return true;
	}

	prune(predicate: (value: V, key: K) => boolean): number {
		let removed = 0;
		for (const [key, entry] of [...this.entries]) {
			if (!predicate(entry.value, key)) continue;
			this.entries.delete(key);
			this.totalBytes -= entry.bytes;
			removed += 1;
		}
		return removed;
	}

	clear(): void {
		this.entries.clear();
		this.totalBytes = 0;
	}

	get size(): number {
		return this.entries.size;
	}

	get bytes(): number {
		return this.totalBytes;
	}
}
