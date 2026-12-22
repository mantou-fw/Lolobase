import { Marked, Renderer } from 'marked';
import { rewriteWikiLinksToMarkdown } from '../../domain/page/page-links.js';
import { slugifyTitle } from '../../domain/page/page-path.js';
import type { PageTocItem } from '../../domain/page/page.types.js';
import { sanitizeRenderedHtml } from '../security/sanitizer.js';
import { isValidUuid } from '../db/record-id.js';
import {
	encodeKrokiPayload,
	normalizeKrokiType,
	renderKatexHtml
} from './diagram.service.js';

export interface RenderedMarkdown {
	html: string;
	toc: PageTocItem[];
}

const CODE_FENCE_OR_INLINE_RE = /(```[\s\S]*?```|`[^`\n]+`)/g;
const DISPLAY_MATH_RE = /\$\$([\s\S]+?)\$\$/g;
const INLINE_MATH_RE = /(?<!\\)\$([^\n$]+?)(?<!\\)\$/g;

function createUniqueSlug(text: string, counts: Map<string, number>): string {
	const base = slugifyTitle(text) || 'section';
	const seen = counts.get(base) ?? 0;
	counts.set(base, seen + 1);
	return seen === 0 ? base : `${base}-${seen}`;
}

function stripInlineTags(html: string): string {
	return html.replace(/<[^>]+>/g, '').trim();
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function preprocessInlineMath(markdown: string): string {
	const parts = markdown.split(CODE_FENCE_OR_INLINE_RE);
	return parts
		.map((part, index) => {
			if (index % 2 === 1) return part;
			return part
				.replace(DISPLAY_MATH_RE, (_, expr: string) => {
					return `\n<div class="wiki-katex-display my-4 overflow-x-auto">${renderKatexHtml(expr, true)}</div>\n`;
				})
				.replace(INLINE_MATH_RE, (_, expr: string) => {
					if (/^\s|\s$/.test(expr)) return `$${expr}$`;
					return `<span class="wiki-katex-inline">${renderKatexHtml(expr, false)}</span>`;
				});
		})
		.join('');
}

function parseEmbedUuid(raw: string, legacyPrefixes: string[]): string | null {
	const trimmed = raw.trim();
	let candidate = trimmed;
	for (const prefix of legacyPrefixes) {
		if (candidate.startsWith(prefix)) {
			candidate = candidate.slice(prefix.length).trim();
			break;
		}
	}
	const normalized = candidate.toLowerCase();
	return isValidUuid(normalized) ? normalized : null;
}

function renderSpecialCodeBlock(langRaw: string | undefined, text: string): string | null {
	const lang = (langRaw ?? '').trim().toLowerCase();
	if (!lang) return null;

	if (lang === 'mermaid') {
		const encoded = Buffer.from(text, 'utf8').toString('base64');
		return `<div class="wiki-diagram wiki-mermaid" data-diagram-type="mermaid" data-diagram-source="${encoded}"><pre><code>${escapeHtml(text)}</code></pre></div>\n`;
	}

	if (lang === 'katex' || lang === 'math' || lang === 'latex') {
		return `<div class="wiki-katex-display my-4 overflow-x-auto">${renderKatexHtml(text, true)}</div>\n`;
	}

	if (lang === 'excalidraw') {
		const trimmed = text.trim();
		const drawingId = parseEmbedUuid(trimmed, ['drawing:']);
		if (drawingId) {
			return `<div class="wiki-diagram wiki-excalidraw" data-diagram-type="excalidraw" data-drawing-id="${escapeHtml(drawingId)}"></div>\n`;
		}
		const encoded = Buffer.from(trimmed, 'utf8').toString('base64');
		return `<div class="wiki-diagram wiki-excalidraw" data-diagram-type="excalidraw" data-excalidraw-source="${encoded}"></div>\n`;
	}

	if (lang === 'kanban') {
		const boardId = parseEmbedUuid(text, ['kanban_board:']);
		if (boardId) {
			return `<div class="wiki-embed wiki-kanban" data-embed-type="kanban" data-kanban-board-id="${escapeHtml(boardId)}"></div>\n`;
		}
		return null;
	}

	if (lang === 'note') {
		const noteId = parseEmbedUuid(text, ['note:']);
		if (noteId) {
			return `<div class="wiki-embed wiki-note" data-embed-type="note" data-note-id="${escapeHtml(noteId)}"></div>\n`;
		}
		return null;
	}

	const krokiCandidate = lang.startsWith('kroki:') ? lang.slice('kroki:'.length) : lang;
	const krokiType = normalizeKrokiType(krokiCandidate);
	if (krokiType) {
		const payload = encodeKrokiPayload(text);
		const url = `/_api/diagrams/kroki/${krokiType}/${payload}`;
		return `<div class="wiki-diagram wiki-kroki" data-diagram-type="${krokiType}" data-diagram-url="${url}"><img src="${url}" alt="${krokiType} diagram" loading="lazy" class="mx-auto max-w-full" /></div>\n`;
	}

	return null;
}

export function renderMarkdownDocument(rawMarkdown: string): RenderedMarkdown {
	const toc: PageTocItem[] = [];
	const slugCounts = new Map<string, number>();
	const renderer = new Renderer();

	renderer.heading = function ({ tokens, depth }) {
		const renderedInline = this.parser.parseInline(tokens);
		const plainText = stripInlineTags(renderedInline);
		const id = createUniqueSlug(plainText, slugCounts);

		if (depth >= 2 && depth <= 4) {
			toc.push({ id, text: plainText, depth });
		}

		return `<h${depth} id="${id}">${renderedInline}</h${depth}>\n`;
	};

	renderer.code = function ({ text, lang }) {
		const special = renderSpecialCodeBlock(lang, text);
		if (special) return special;
		const langClass = lang ? ` class="language-${escapeHtml(lang.trim())}"` : '';
		return `<pre><code${langClass}>${escapeHtml(text)}</code></pre>\n`;
	};

	const marked = new Marked({
		gfm: true,
		breaks: false,
		renderer
	});

	const withLinks = rewriteWikiLinksToMarkdown(rawMarkdown);
	const withMath = preprocessInlineMath(withLinks);
	const rawHtml = marked.parse(withMath) as string;
	const html = sanitizeRenderedHtml(rawHtml);

	return { html, toc };
}
