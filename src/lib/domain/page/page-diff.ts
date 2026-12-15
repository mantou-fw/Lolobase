import type { PageDiffLine, PageDiffSummary } from './page.types.js';

function splitLines(text: string): string[] {
	if (!text) return [];
	return text.replace(/\r\n/g, '\n').split('\n');
}

// Trim shared edges before computing the longest common subsequence. For very
// large rewrites show the middle as a replacement instead of allocating an
// unbounded quadratic matrix in the browser or server.
const MAX_CELLS = 2_000_000;

export function computeLineDiff(beforeText: string, afterText: string): PageDiffLine[] {
	const left = splitLines(beforeText);
	const right = splitLines(afterText);
	const lines: PageDiffLine[] = [];
	let i = 0;
	let j = 0;
	let endLeft = left.length;
	let endRight = right.length;

	function same() {
		lines.push({ type: 'same', content: left[i], leftLine: i + 1, rightLine: j + 1 });
		i++;
		j++;
	}
	while (i < endLeft && j < endRight && left[i] === right[j]) same();
	while (endLeft > i && endRight > j && left[endLeft - 1] === right[endRight - 1]) {
		endLeft--;
		endRight--;
	}

	const offset = i;
	const width = endRight - offset + 1;
	const cells = (endLeft - offset + 1) * width;
	if (i < endLeft && j < endRight && cells <= MAX_CELLS) {
		const lengths = new Uint32Array(cells);
		const index = (row: number, col: number) => (row - offset) * width + col - offset;
		for (let r = endLeft - 1; r >= offset; r--) {
			for (let c = endRight - 1; c >= offset; c--) {
				const k = index(r, c);
				lengths[k] = left[r] === right[c]
					? lengths[k + width + 1] + 1
					: Math.max(lengths[k + width], lengths[k + 1]);
			}
		}
		while (i < endLeft && j < endRight) {
			if (left[i] === right[j]) {
				same();
			} else if (lengths[index(i + 1, j)] >= lengths[index(i, j + 1)]) {
				lines.push({ type: 'removed', content: left[i], leftLine: i + 1, rightLine: null });
				i++;
			} else {
				lines.push({ type: 'added', content: right[j], leftLine: null, rightLine: j + 1 });
				j++;
			}
		}
	}

	while (i < endLeft) {
		lines.push({ type: 'removed', content: left[i], leftLine: i + 1, rightLine: null });
		i++;
	}
	while (j < endRight) {
		lines.push({ type: 'added', content: right[j], leftLine: null, rightLine: j + 1 });
		j++;
	}
	while (i < left.length) same();
	return lines;
}

export function summarizeDiff(lines: PageDiffLine[]): PageDiffSummary {
	let added = 0;
	let removed = 0;
	let unchanged = 0;

	for (const line of lines) {
		if (line.type === 'added') added += 1;
		else if (line.type === 'removed') removed += 1;
		else unchanged += 1;
	}

	return { added, removed, unchanged };
}
