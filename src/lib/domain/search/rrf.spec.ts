import { describe, expect, it } from 'vitest';
import { DEFAULT_RRF_K, reciprocalRankFusion } from './rrf.js';

interface Item {
	id: string;
}

const keyOf = (item: Item): string => item.id;
const item = (id: string): Item => ({ id });

describe('reciprocalRankFusion', () => {
	it('uses k=60 by default and sums 1/(k+rank) across lists', () => {
		expect(DEFAULT_RRF_K).toBe(60);
		const fused = reciprocalRankFusion(
			[{ items: [item('a'), item('b')] }, { items: [item('b'), item('c')] }],
			keyOf
		);
		const byKey = new Map(fused.map((entry) => [entry.key, entry]));
		expect(byKey.get('b')!.score).toBeCloseTo(1 / 62 + 1 / 61, 12);
		expect(byKey.get('a')!.score).toBeCloseTo(1 / 61, 12);
		expect(byKey.get('c')!.score).toBeCloseTo(1 / 62, 12);
		expect(fused.map((entry) => entry.key)).toEqual(['b', 'a', 'c']);
	});

	it('orders by fused score even when a list leader is absent from another list', () => {
		const fused = reciprocalRankFusion(
			[
				{ items: [item('a'), item('b'), item('c')] },
				{ items: [item('c'), item('a')] }
			],
			keyOf
		);
		// a: 1/61 + 1/62, c: 1/63 + 1/61 -> a wins
		expect(fused.map((entry) => entry.key)).toEqual(['a', 'c', 'b']);
		expect(fused[0]!.ranks).toEqual([1, 2]);
		expect(fused[1]!.ranks).toEqual([3, 1]);
		expect(fused[2]!.ranks).toEqual([2, 0]);
	});

	it('respects the k parameter and list weights', () => {
		const fused = reciprocalRankFusion(
			[
				{ items: [item('a')] },
				{ items: [item('b')], weight: 3 }
			],
			keyOf,
			{ k: 0 }
		);
		expect(fused.map((entry) => entry.key)).toEqual(['b', 'a']);
		expect(fused[0]!.score).toBe(3);
		expect(fused[1]!.score).toBe(1);
	});

	it('deduplicates repeated keys inside one list and keeps only the best rank', () => {
		const fused = reciprocalRankFusion([{ items: [item('a'), item('b'), item('a')] }], keyOf);
		const a = fused.find((entry) => entry.key === 'a')!;
		expect(a.ranks).toEqual([1]);
		expect(a.score).toBeCloseTo(1 / 61, 12);
	});

	it('is deterministic for ties', () => {
		const first = reciprocalRankFusion([{ items: [item('b')] }, { items: [item('a')] }], keyOf);
		const second = reciprocalRankFusion([{ items: [item('b')] }, { items: [item('a')] }], keyOf);
		expect(first.map((entry) => entry.key)).toEqual(second.map((entry) => entry.key));
		expect(first.map((entry) => entry.key)).toEqual(['a', 'b']);
	});
});
