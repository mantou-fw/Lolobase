/** Reciprocal Rank Fusion (RRF) shared by public hybrid search and MCP tools. */

export const DEFAULT_RRF_K = 60;

export interface RankedList<T> {
	items: readonly T[];
	/** Optional multiplier applied to this list's contributions (default 1). */
	weight?: number;
}

export interface FusedRank<T> {
	item: T;
	key: string;
	score: number;
	/** 1-based rank per input list; 0 when the item did not appear in that list. */
	ranks: number[];
}

/**
 * Fuses any number of ranked lists with RRF: `score = Σ weight / (k + rank)`.
 * Duplicate keys inside one list only count once (first/best position wins).
 * Output order is deterministic: score desc, best rank asc, then key asc.
 */
export function reciprocalRankFusion<T>(
	lists: readonly RankedList<T>[],
	keyOf: (item: T) => string,
	options: { k?: number } = {}
): FusedRank<T>[] {
	const k = Number.isFinite(options.k) ? Math.max(0, Math.floor(options.k!)) : DEFAULT_RRF_K;
	const fused = new Map<string, FusedRank<T>>();

	lists.forEach((list, listIndex) => {
		const rawWeight = list.weight ?? 1;
		const weight = Number.isFinite(rawWeight) && rawWeight > 0 ? rawWeight : 1;
		const seen = new Set<string>();
		list.items.forEach((item, index) => {
			const key = keyOf(item);
			if (!key || seen.has(key)) return;
			seen.add(key);
			const rank = index + 1;
			const existing = fused.get(key);
			if (existing) {
				existing.score += weight / (k + rank);
				existing.ranks[listIndex] = rank;
				return;
			}
			const ranks = new Array<number>(lists.length).fill(0);
			ranks[listIndex] = rank;
			fused.set(key, { item, key, score: weight / (k + rank), ranks });
		});
	});

	const bestRank = (entry: FusedRank<T>): number => {
		const present = entry.ranks.filter((rank) => rank > 0);
		return present.length > 0 ? Math.min(...present) : Number.MAX_SAFE_INTEGER;
	};

	return [...fused.values()].sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		const rankDelta = bestRank(a) - bestRank(b);
		if (rankDelta !== 0) return rankDelta;
		return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
	});
}
