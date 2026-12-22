import { slugifyTitle } from '../page/page-path.js';

export interface DocChunkPlan {
	chunkIndex: number;
	content: string;
	heading: string;
	headingPath: string[];
	anchor: string;
	tokenCount: number;
}

export interface DocChunkingOptions {
	maxChars?: number;
	overlapChars?: number;
}

const DEFAULT_MAX_CHARS = 1200;
const DEFAULT_OVERLAP_CHARS = 150;

interface HeadingFrame {
	depth: number;
	text: string;
}

interface SectionDraft {
	headingPath: string[];
	anchor: string;
	lines: string[];
}

function stripInlineMarkdown(raw: string): string {
	return raw
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, label?: string) =>
			(label || target).trim()
		)
		.replace(/`([^`]*)`/g, '$1')
		.replace(/(\*\*|__)(.*?)\1/g, '$2')
		.replace(/(\*|_)(.*?)\1/g, '$2')
		.replace(/~~(.*?)~~/g, '$1')
		.replace(/<[^>]+>/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function splitText(text: string, maxChars: number, overlapChars: number): string[] {
	const normalized = text.replace(/\r\n/g, '\n').trim();
	if (!normalized) return [];
	if (normalized.length <= maxChars) return [normalized];
	const chunks: string[] = [];
	let start = 0;
	while (start < normalized.length) {
		let end = Math.min(normalized.length, start + maxChars);
		if (end < normalized.length) {
			const searchFrom = start + Math.floor(maxChars * 0.55);
			const candidates = [
				normalized.lastIndexOf('\n\n', end),
				normalized.lastIndexOf('\n', end),
				normalized.lastIndexOf(' ', end)
			];
			for (const candidate of candidates) {
				if (candidate > searchFrom && candidate > start) {
					end = candidate;
					break;
				}
			}
		}
		const chunk = normalized.slice(start, end).trim();
		if (chunk) chunks.push(chunk);
		if (end >= normalized.length) break;
		const nextStart = Math.max(start + 1, end - overlapChars);
		if (nextStart <= start) break;
		start = nextStart;
	}
	return chunks;
}

/**
 * Heading-aware Markdown chunking. Anchors match the renderer's heading slug
 * algorithm (slugifyTitle + duplicate suffix per page) so citations deep-link
 * to the rendered heading.
 */
export function chunkMarkdownDocument(
	content: string,
	options: DocChunkingOptions = {}
): DocChunkPlan[] {
	const maxChars = Math.max(200, Math.floor(options.maxChars ?? DEFAULT_MAX_CHARS));
	const overlapChars = Math.max(
		0,
		Math.min(maxChars - 1, Math.floor(options.overlapChars ?? DEFAULT_OVERLAP_CHARS))
	);
	const lines = content.replace(/\r\n/g, '\n').split('\n');
	const slugCounts = new Map<string, number>();
	const headingStack: HeadingFrame[] = [];
	const sections: SectionDraft[] = [];
	let current: SectionDraft = { headingPath: [], anchor: '', lines: [] };
	let fenceMarker: string | null = null;

	const flush = () => {
		if (current.lines.some((line) => line.trim().length > 0)) {
			sections.push(current);
		}
	};

	for (const line of lines) {
		const trimmedStart = line.trimStart();
		const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmedStart);
		if (fenceMatch) {
			const marker = fenceMatch[1]![0]!;
			if (!fenceMarker) fenceMarker = marker;
			else if (fenceMarker === marker) fenceMarker = null;
			current.lines.push(line);
			continue;
		}
		if (fenceMarker) {
			current.lines.push(line);
			continue;
		}
		const headingMatch = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
		if (!headingMatch) {
			current.lines.push(line);
			continue;
		}
		flush();
		const depth = headingMatch[1]!.length;
		const text = stripInlineMarkdown(headingMatch[2] ?? '');
		const base = slugifyTitle(text) || 'section';
		const seen = slugCounts.get(base) ?? 0;
		slugCounts.set(base, seen + 1);
		const anchor = seen === 0 ? base : `${base}-${seen}`;
		while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.depth >= depth) {
			headingStack.pop();
		}
		headingStack.push({ depth, text });
		current = {
			headingPath: headingStack.map((item) => item.text),
			anchor,
			lines: []
		};
	}
	flush();

	const plans: DocChunkPlan[] = [];
	let chunkIndex = 0;
	for (const section of sections) {
		const body = section.lines.join('\n').trim();
		if (!body) continue;
		for (const piece of splitText(body, maxChars, overlapChars)) {
			plans.push({
				chunkIndex,
				content: piece,
				heading: section.headingPath.join(' > '),
				headingPath: [...section.headingPath],
				anchor: section.anchor,
				tokenCount: Math.max(1, Math.ceil(piece.length / 4))
			});
			chunkIndex += 1;
		}
	}
	return plans;
}
