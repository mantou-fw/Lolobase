import { parseDocument } from 'htmlparser2';
import { Marked, Renderer } from 'marked';
import {
	rewriteWikiLinksToMarkdownWithRanges
} from '../../domain/page/page-links.js';
import { slugifyTitle } from '../../domain/page/page-path.js';
import type { PageTocItem } from '../../domain/page/page.types.js';
import { sanitizeRenderedHtml } from '../security/sanitizer.js';
import { isValidUuid } from '../db/record-id.js';
import {
	encodeKrokiPayload,
	normalizeKrokiType,
	renderKatexHtml
} from './diagram.service.js';
import {
	analyzeMarkdownProtected,
	createHtmlWrapperTracker,
	type MarkdownProtectedRange
} from './markdown-ast.js';
import { createMdxBudget, processMdxComponents, type MdxBudget } from './markdown-components.js';

export interface RenderedMarkdown {
	html: string;
	toc: PageTocItem[];
	/** Present when the safe fallback renderer was returned instead of parsed HTML. */
	complexityError?: string;
	error?: string;
}

export interface RenderMarkdownAuditHeading {
	depth: number;
	id: string;
	text: string;
	/** True only when the heading was rendered at the document's top level. */
	topLevel?: boolean;
}

export interface RenderedMarkdownWithAudit extends RenderedMarkdown {
	headings: RenderMarkdownAuditHeading[];
}

export interface RenderMarkdownOptions {
	/** Reusable snippet map keyed by snippet name (content is markdown and sanitized). */
	snippets?: Record<string, string>;
	/** Public docs rendering: wiki links point to /w/<workspace>/<path> and internal embeds fall back to code. */
	publicDocs?: boolean;
	workspaceSlug?: string;
	/** Canonical public site origin used for same-origin absolute asset rewrites. */
	siteOrigin?: string;
}

interface RenderState {
	toc: PageTocItem[];
	slugCounts: Map<string, number>;
	depth: number;
	stack: string[];
	budget: MdxBudget;
	headingAudit?: RenderMarkdownAuditHeading[];
	complexityState?: { error: string | null };
	renderNesting?: number;
}

const DISPLAY_MATH_RE = /\$\$([\s\S]+?)\$\$/g;
const INLINE_MATH_RE = /(?<!\\)\$([^\n$]+?)(?<!\\)\$/g;

function createUniqueSlug(text: string, counts: Map<string, number>): string {
	const base = slugifyTitle(text) || 'section';
	const seen = counts.get(base) ?? 0;
	counts.set(base, seen + 1);
	return seen === 0 ? base : `${base}-${seen}`;
}

interface SimpleHtmlNode {
	type?: string;
	data?: string;
	children?: SimpleHtmlNode[];
}

function stripInlineTags(html: string, options: { decodeEntities?: boolean; collapseWhitespace?: boolean } = {}): string {
	const document = parseDocument(html, {
		decodeEntities: options.decodeEntities ?? false
	}) as unknown as SimpleHtmlNode;
	const parts: string[] = [];
	const stack = [...(document.children ?? [])].reverse();
	while (stack.length > 0) {
		const node = stack.pop()!;
		if (node.type === 'text' && typeof node.data === 'string') {
			parts.push(node.data);
		}
		if (node.children && node.children.length > 0) {
			for (let index = node.children.length - 1; index >= 0; index -= 1) {
				stack.push(node.children[index]!);
			}
		}
	}
	const text = parts.join('');
	return options.collapseWhitespace ? text.replace(/\s+/g, ' ').trim() : text.trim();
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function transformMathSegment(segment: string): string {
	return segment
		.replace(DISPLAY_MATH_RE, (_, expr: string) => {
			return `\n<div class="wiki-katex-display my-4 overflow-x-auto">${renderKatexHtml(expr, true)}</div>\n`;
		})
		.replace(INLINE_MATH_RE, (_, expr: string) => {
			if (/^\s|\s$/.test(expr)) return `$${expr}$`;
			return `<span class="wiki-katex-inline">${renderKatexHtml(expr, false)}</span>`;
		});
}

function preprocessInlineMathWithRanges(
	markdown: string,
	protectedRanges: readonly MarkdownProtectedRange[]
): { markdown: string; protectedRanges: MarkdownProtectedRange[] } {
	if (protectedRanges.length === 0) {
		return { markdown: transformMathSegment(markdown), protectedRanges: [] };
	}
	let output = '';
	let cursor = 0;
	const mapped: MarkdownProtectedRange[] = [];
	for (const range of protectedRanges) {
		const start = Math.max(cursor, Math.min(markdown.length, range.start));
		const end = Math.max(start, Math.min(markdown.length, range.end));
		if (start > cursor) {
			output += transformMathSegment(markdown.slice(cursor, start));
		}
		if (end > start) {
			const mappedStart = output.length;
			output += markdown.slice(start, end);
			mapped.push({ start: mappedStart, end: output.length });
			cursor = end;
		}
	}
	if (cursor < markdown.length) {
		output += transformMathSegment(markdown.slice(cursor));
	}
	return { markdown: output, protectedRanges: mapped };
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

function renderSpecialCodeBlock(
	langRaw: string | undefined,
	text: string,
	publicDocs = false
): string | null {
	const lang = (langRaw ?? '').trim().toLowerCase();
	if (!lang) return null;

	if (lang === 'mermaid') {
		const encoded = Buffer.from(text, 'utf8').toString('base64');
		return `<div class="wiki-diagram wiki-mermaid" data-diagram-type="mermaid" data-diagram-source="${encoded}"><pre><code>${escapeHtml(text)}</code></pre></div>\n`;
	}

	if (lang === 'katex' || lang === 'math' || lang === 'latex') {
		return `<div class="wiki-katex-display my-4 overflow-x-auto">${renderKatexHtml(text, true)}</div>\n`;
	}

	// Public docs do not hydrate internal drawing/note/kanban/Excalidraw tools.
	if (publicDocs && ['excalidraw', 'kanban', 'note'].includes(lang)) return null;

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

function renderMarkdownHtml(
	rawMarkdown: string,
	options: RenderMarkdownOptions,
	state: RenderState
): string {
	const toc = state.toc;
	const slugCounts = state.slugCounts;
	const renderer = new Renderer();
	let blockNesting = 0;
	const rawWrapperTracker = createHtmlWrapperTracker();
	const baseHtml = renderer.html;
	renderer.html = function (token) {
		const block = (token as { block?: boolean }).block === true;
		const text = typeof token === 'string' ? token : token?.text ?? '';
		if (block) rawWrapperTracker.write(text);
		return baseHtml.call(this, token);
	};
	const baseBlockquote = renderer.blockquote;
	renderer.blockquote = function (token) {
		blockNesting += 1;
		try {
			return baseBlockquote.call(this, token);
		} finally {
			blockNesting -= 1;
		}
	};
	const baseList = renderer.list;
	renderer.list = function (token) {
		blockNesting += 1;
		try {
			return baseList.call(this, token);
		} finally {
			blockNesting -= 1;
		}
	};

	renderer.heading = function ({ tokens, depth }) {
		const topLevel =
			blockNesting === 0 &&
			(state.renderNesting ?? 0) === 0 &&
			rawWrapperTracker.depth() === 0;
		const renderedInline = this.parser.parseInline(tokens);
		const slugText = stripInlineTags(renderedInline);
		const auditText = stripInlineTags(renderedInline, {
			decodeEntities: true,
			collapseWhitespace: true
		});
		const id = createUniqueSlug(slugText, slugCounts);
		state.headingAudit?.push({
			depth,
			id,
			text: auditText,
			topLevel
		});

		if (depth >= 2 && depth <= 4) {
			toc.push({ id, text: auditText, depth });
		}

		return `<h${depth} id="${id}">${renderedInline}</h${depth}>\n`;
	};

	renderer.code = function ({ text, lang }) {
		const special = renderSpecialCodeBlock(lang, text, Boolean(options.publicDocs));
		if (special) return special;
		const langClass = lang ? ` class="language-${escapeHtml(lang.trim())}"` : '';
		return `<pre><code${langClass}>${escapeHtml(text)}</code></pre>\n`;
	};

	const marked = new Marked({
		gfm: true,
		breaks: false,
		renderer
	});

	const workspacePrefix =
		options.publicDocs && options.workspaceSlug
			? `/w/${encodeURIComponent(options.workspaceSlug)}`
			: '';
	const protectedAnalysis = analyzeMarkdownProtected(rawMarkdown);
	if (protectedAnalysis.error) {
		throw new Error(protectedAnalysis.error);
	}
	const rewritten = rewriteWikiLinksToMarkdownWithRanges(
		rawMarkdown,
		workspacePrefix,
		protectedAnalysis.ranges
	);
	const withMath = preprocessInlineMathWithRanges(
		rewritten.markdown,
		rewritten.protectedRanges
	);
	const processed = processMdxComponents(withMath.markdown, {
		snippets: options.snippets ?? {},
		depth: state.depth,
		stack: state.stack,
		budget: state.budget,
		complexityState: state.complexityState,
		protectedRanges: withMath.protectedRanges,
		renderInner: (innerMarkdown, snippets, stack, depth, budget) =>
			renderMarkdownHtml(
				innerMarkdown,
				{ ...options, snippets },
				{
					...state,
					depth,
					stack,
					budget,
					renderNesting: (state.renderNesting ?? 0) + 1
				}
			)
	});
	if (processed.complexityError || state.complexityState?.error) {
		throw new Error(processed.complexityError ?? state.complexityState?.error ?? 'Markdown complexity error');
	}
	const rawHtml = marked.parse(processed.markdown) as string;
	const withComponents = rawHtml.replace(
		/<div\s+data-mdx-placeholder="([^"]+)"\s*><\/div>/g,
		(full, key: string) => processed.tokens.get(key) ?? full
	);
	return sanitizeRenderedHtml(withComponents, {
		publicDocs: Boolean(options.publicDocs),
		workspaceSlug: options.workspaceSlug,
		siteOrigin: options.siteOrigin
	});
}

function safeMarkdownErrorHtml(message: string): string {
	return `\n<div class="markdown-error" role="alert">Unable to render Markdown: ${escapeHtml(message)}</div>\n`;
}

function renderMarkdownSafely(
	rawMarkdown: string,
	options: RenderMarkdownOptions,
	state: RenderState,
	complexityState: { error: string | null }
): string {
	try {
		const html = renderMarkdownHtml(rawMarkdown, options, state);
		if (complexityState.error) throw new Error(complexityState.error);
		return html;
	} catch (error) {
		const message =
			error instanceof Error && error.message
				? error.message
				: 'Markdown rendering failed';
		complexityState.error ||= message;
		state.toc.length = 0;
		state.slugCounts.clear();
		if (state.headingAudit) state.headingAudit.length = 0;
		return safeMarkdownErrorHtml(message);
	}
}

export function renderMarkdownDocument(
	rawMarkdown: string,
	options: RenderMarkdownOptions = {}
): RenderedMarkdown {
	const toc: PageTocItem[] = [];
	const complexityState = { error: null as string | null };
	const html = renderMarkdownSafely(
		rawMarkdown,
		options,
		{
			toc,
			slugCounts: new Map<string, number>(),
			depth: 0,
			stack: [],
			budget: createMdxBudget(),
			complexityState,
			renderNesting: 0
		},
		complexityState
	);
	return {
		html,
		toc,
		...(complexityState.error
			? { complexityError: complexityState.error, error: complexityState.error }
			: {})
	};
}

/** Same render pipeline as renderMarkdownDocument plus the renderer's heading audit trail. */
export function renderMarkdownDocumentWithAudit(
	rawMarkdown: string,
	options: RenderMarkdownOptions = {}
): RenderedMarkdownWithAudit {
	const toc: PageTocItem[] = [];
	const headings: RenderMarkdownAuditHeading[] = [];
	const complexityState = { error: null as string | null };
	const html = renderMarkdownSafely(
		rawMarkdown,
		options,
		{
			toc,
			slugCounts: new Map<string, number>(),
			depth: 0,
			stack: [],
			budget: createMdxBudget(),
			headingAudit: headings,
			complexityState,
			renderNesting: 0
		},
		complexityState
	);
	return {
		html,
		toc,
		headings,
		...(complexityState.error
			? { complexityError: complexityState.error, error: complexityState.error }
			: {})
	};
}

export function renderPublicMarkdownDocument(
	rawMarkdown: string,
	workspaceSlug: string,
	snippets: Record<string, string> = {},
	siteOrigin?: string
): RenderedMarkdown {
	return renderMarkdownDocument(rawMarkdown, {
		publicDocs: true,
		workspaceSlug,
		siteOrigin,
		snippets
	});
}
