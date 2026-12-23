import { unified } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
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

interface MdPosition {
	start: { offset?: number };
	end: { offset?: number };
}

interface MdNode {
	type?: string;
	depth?: number;
	value?: string;
	position?: MdPosition;
	children?: MdNode[];
}

interface HeadingFrame {
	depth: number;
	text: string;
}

interface SectionDraft {
	headingPath: string[];
	anchor: string;
	content: string;
}

function extractAstHeadingText(node: MdNode): string {
	const parts: string[] = [];
	const stack: MdNode[] = [];
	for (let index = (node.children?.length ?? 0) - 1; index >= 0; index -= 1) {
		stack.push(node.children![index]!);
	}
	while (stack.length > 0) {
		const current = stack.pop()!;
		if (
			current.type === 'text' ||
			current.type === 'inlineCode' ||
			current.type === 'inlineMath' ||
			current.type === 'math'
		) {
			if (typeof current.value === 'string') parts.push(current.value);
			continue;
		}
		if (current.type === 'html' || current.type === 'image' || current.type === 'imageReference') {
			continue;
		}
		if (current.type === 'break') {
			parts.push(' ');
			continue;
		}
		if (current.children && current.children.length > 0) {
			for (let index = current.children.length - 1; index >= 0; index -= 1) {
				stack.push(current.children[index]!);
			}
		}
	}
	return parts.join('').replace(/\s+/g, ' ').trim();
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

function escapeBareAmpersands(raw: string): string {
	return raw.replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);)/gi, '&amp;');
}

function parseMarkdownRoot(content: string): MdNode {
	const processor = unified().use(remarkParse).use(remarkGfm);
	return processor.parse(content) as unknown as MdNode;
}

/**
 * Heading-aware Markdown chunking built on the shared remark AST.
 * Anchors use the same slug algorithm as the renderer (slugifyTitle +
 * duplicate suffix per page) so citations deep-link to rendered headings.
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
	const normalizedContent = content.replace(/\r\n/g, '\n');
	const root = parseMarkdownRoot(normalizedContent);
	const children = root.children ?? [];
	const slugCounts = new Map<string, number>();
	const headingStack: HeadingFrame[] = [];
	const sections: SectionDraft[] = [];
	let currentHeadingPath: string[] = [];
	let currentAnchor = '';
	let sectionStart = 0;

	const pushSection = (endOffset: number): void => {
		const body = normalizedContent
			.slice(sectionStart, Math.max(sectionStart, endOffset))
			.trim();
		if (body) {
			sections.push({
				headingPath: [...currentHeadingPath],
				anchor: currentAnchor,
				content: body
			});
		}
	};

	for (const child of children) {
		const startOffset = child.position?.start.offset;
		const endOffset = child.position?.end.offset;
		if (typeof startOffset !== 'number' || typeof endOffset !== 'number') continue;
		if (child.type === 'heading') {
			pushSection(startOffset);
			const depth = Math.max(1, Math.min(6, child.depth ?? 1));
			const headingText = extractAstHeadingText(child);
			// Match the renderer's slug text normalization (bare ampersands are
			// normalized to &amp; before slugification by the unified pipeline).
			const base = slugifyTitle(escapeBareAmpersands(headingText)) || 'section';
			const seen = slugCounts.get(base) ?? 0;
			slugCounts.set(base, seen + 1);
			currentAnchor = seen === 0 ? base : `${base}-${seen}`;
			while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.depth >= depth) {
				headingStack.pop();
			}
			headingStack.push({ depth, text: headingText });
			currentHeadingPath = headingStack.map((item) => item.text);
			sectionStart = endOffset;
		}
	}
	pushSection(normalizedContent.length);

	const plans: DocChunkPlan[] = [];
	let chunkIndex = 0;
	for (const section of sections) {
		for (const piece of splitText(section.content, maxChars, overlapChars)) {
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

/** Exported for heading/anchor compatibility tests. */
export function plainHeadingTextFromMarkdown(rawHeading: string): string {
	return stripInlineMarkdown(rawHeading);
}
