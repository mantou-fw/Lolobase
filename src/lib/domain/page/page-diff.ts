import type { PageDiffLine, PageDiffSummary } from './page.types.js';

function splitLines(text: string): string[] {
	if (!text) return [];
	return text.replace(/\r\n/g, '\n').split('\n');
}

function buildLcsMatrix(left: string[], right: string[]): number[][] {
	const rows = left.length;
	const cols = right.length;
	const matrix: number[][] = Array.from({ length: rows + 1 }, () => new Array(cols + 1).fill(0));

	for (let i = rows - 1; i >= 0; i--) {
		for (let j = cols - 1; j >= 0; j--) {
			matrix[i][j] =
				left[i] === right[j]
					? matrix[i + 1][j + 1] + 1
					: Math.max(matrix[i + 1][j], matrix[i][j + 1]);
		}
	}
	return matrix;
}

export function computeLineDiff(beforeText: string, afterText: string): PageDiffLine[] {
	const left = splitLines(beforeText);
	const right = splitLines(afterText);
	const matrix = buildLcsMatrix(left, right);
	const lines: PageDiffLine[] = [];

	let i = 0;
	let j = 0;

	while (i < left.length && j < right.length) {
		if (left[i] === right[j]) {
			lines.push({ type: 'same', content: left[i], leftLine: i + 1, rightLine: j + 1 });
			i += 1;
			j += 1;
		} else if (matrix[i + 1][j] >= matrix[i][j + 1]) {
			lines.push({ type: 'removed', content: left[i], leftLine: i + 1, rightLine: null });
			i += 1;
		} else {
			lines.push({ type: 'added', content: right[j], leftLine: null, rightLine: j + 1 });
			j += 1;
		}
	}

	while (i < left.length) {
		lines.push({ type: 'removed', content: left[i], leftLine: i + 1, rightLine: null });
		i += 1;
	}

	while (j < right.length) {
		lines.push({ type: 'added', content: right[j], leftLine: null, rightLine: j + 1 });
		j += 1;
	}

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
