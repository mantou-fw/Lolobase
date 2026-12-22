import { Marked, Renderer } from 'marked';
import { slugifyTitle } from '../page/page-path.js';

export interface ScannedMarkdownHeading {
	depth: number;
	text: string;
	id: string;
}

function stripInlineTags(html: string): string {
	return html.replace(/<[^>]+>/g, '').trim();
}

/**
 * Scan headings with the same marked parser + renderer heading logic used by
 * markdown.service.ts so heading IDs/anchors match rendered output.
 */
export function scanMarkdownHeadings(markdown: string): ScannedMarkdownHeading[] {
	const headings: ScannedMarkdownHeading[] = [];
	const counts = new Map<string, number>();
	const renderer = new Renderer();
	renderer.heading = function ({ tokens, depth }) {
		const renderedInline = this.parser.parseInline(tokens);
		const plainText = stripInlineTags(renderedInline);
		const base = slugifyTitle(plainText) || 'section';
		const seen = counts.get(base) ?? 0;
		counts.set(base, seen + 1);
		const id = seen === 0 ? base : `${base}-${seen}`;
		headings.push({ depth, text: plainText, id });
		return `<h${depth} id="${id}">${renderedInline}</h${depth}>\n`;
	};
	const marked = new Marked({ gfm: true, breaks: false, renderer });
	marked.parse(markdown);
	return headings;
}

export function firstMarkdownHeadingTitle(markdown: string): string {
	return scanMarkdownHeadings(markdown)[0]?.text ?? '';
}

/**
 * Replace Markdown code regions (backtick/tilde fences, nested fences,
 * indented code blocks, inline code spans) with spaces while preserving line
 * breaks and rough character positions for link/reference scanning.
 */
export function maskMarkdownCode(markdown: string): string {
	const source = markdown.replace(/\r\n/g, '\n');
	const lines = source.split('\n');
	let fenceChar = '';
	let fenceLen = 0;
	const maskedLines = lines.map((line) => {
		if (fenceChar) {
			const marker = fenceChar === '`' ? '`' : '~';
			const closeRe = new RegExp(`^ {0,3}${marker}{${fenceLen},}[ \\t]*$`);
			if (closeRe.test(line)) {
				fenceChar = '';
				fenceLen = 0;
			}
			return ' '.repeat(line.length);
		}
		const openMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (
			openMatch &&
			!(openMatch[1]!.startsWith('`') && (openMatch[2] ?? '').includes('`'))
		) {
			fenceChar = openMatch[1]![0]!;
			fenceLen = openMatch[1]!.length;
			return ' '.repeat(line.length);
		}
		if (/^(?: {4}|\t)/.test(line)) {
			return ' '.repeat(line.length);
		}
		return line;
	});
	const masked = maskedLines.join('\n');
	return masked.replace(/(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g, (match) =>
		match.replace(/[^\n]/g, ' ')
	);
}

/** Collect explicit HTML heading ids (`<h2 id="custom">...</h2>`) outside code. */
export function extractExplicitHeadingIds(markdown: string): string[] {
	const masked = maskMarkdownCode(markdown);
	const ids: string[] = [];
	const headingRe =
		/<h[1-6]\b[^>]*\bid\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;
	for (const match of masked.matchAll(headingRe)) {
		const id = (match[1] ?? match[2] ?? match[3] ?? '').trim();
		if (id) ids.push(id);
	}
	return ids;
}
