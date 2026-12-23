import { unified } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import { visit } from 'unist-util-visit';
import { parse as parseYaml } from 'yaml';
import { chunkMarkdownDocument, type DocChunkPlan } from '../../domain/reader/doc-chunking.js';
import { rewriteWikiLinksToMarkdownWithRanges } from '../../domain/page/page-links.js';
import { slugifyTitle } from '../../domain/page/page-path.js';
import type { PageTocItem } from '../../domain/page/page.types.js';
import { sanitizeRenderedHtml, buildPublicAssetPath, parsePublicAssetReference } from '../security/sanitizer.js';
import { isValidUuid } from '../db/record-id.js';
import { encodeKrokiPayload, normalizeKrokiType, renderKatexHtml } from './diagram.service.js';
import {
	analyzeMarkdownProtected,
	createHtmlWrapperTracker,
	normalizeMarkdownPlainText,
	parseMarkdownAst,
	type MarkdownAstNode,
	type MarkdownProtectedRange
} from './markdown-ast.js';
import { createMdxBudget, processMdxComponents, type MdxBudget } from './markdown-components.js';
import { renderHighlightedCodeBlock } from './code-highlight.js';

export interface RenderMarkdownOptions {
	/** Reusable snippet map keyed by snippet name (content is markdown and sanitized). */
	snippets?: Record<string, string>;
	/** Public docs rendering: wiki links point to /w/<workspace>/<path> and internal embeds fall back to code. */
	publicDocs?: boolean;
	workspaceSlug?: string;
	/** Canonical public site origin used for same-origin absolute asset rewrites. */
	siteOrigin?: string;
}

export interface RenderMarkdownAuditHeading {
	depth: number;
	id: string;
	text: string;
	/** True only when the heading was rendered at the document's top level. */
	topLevel?: boolean;
}

export type ContentLinkKind = 'internal' | 'external' | 'anchor' | 'asset' | 'other';

export interface ContentLink {
	kind: ContentLinkKind;
	href: string;
	/** Normalized internal page path when kind === 'internal'. */
	targetPath?: string;
	text: string;
}

export interface ContentPipelineOptions extends RenderMarkdownOptions {
	maxChars?: number;
	overlapChars?: number;
	/** Disable AST chunk generation for callers that only need HTML/TOC/audit. */
	includeChunks?: boolean;
}

export interface ContentPipelineResult {
	html: string;
	/** Parsed YAML frontmatter when the input document starts with a frontmatter block. */
	frontmatter: Record<string, unknown>;
	/** Clean plain Markdown source with wiki links normalized to standard links. */
	markdown: string;
	toc: PageTocItem[];
	headingAudit: RenderMarkdownAuditHeading[];
	headings: RenderMarkdownAuditHeading[];
	chunks: DocChunkPlan[];
	links: ContentLink[];
	assetIds: string[];
	/** Present when the safe fallback renderer was returned instead of parsed HTML. */
	complexityError?: string;
	error?: string;
}

interface PipelineAnalysis {
	links: ContentLink[];
	linkKeys: Set<string>;
	assetIds: Set<string>;
}

interface PipelineState {
	toc: PageTocItem[];
	slugCounts: Map<string, number>;
	depth: number;
	stack: string[];
	budget: MdxBudget;
	headingAudit: RenderMarkdownAuditHeading[];
	complexityState: { error: string | null };
	renderNesting: number;
	analysis: PipelineAnalysis;
	plainMarkdown?: string;
}

interface MdPosition {
	start: { offset?: number; line?: number; column?: number };
	end: { offset?: number; line?: number; column?: number };
}

interface MdNode {
	type: string;
	value?: string;
	url?: string;
	lang?: string | null;
	meta?: string | null;
	depth?: number;
	identifier?: string;
	label?: string;
	children?: MdNode[];
	position?: MdPosition;
	data?: Record<string, unknown>;
	[key: string]: unknown;
}

interface ParentNode extends MdNode {
	children?: MdNode[];
}

const FRONTMATTER_RE =
	/^---[ \t]*\r?\n(?:---[ \t]*(?:\r?\n|$)|([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$))/;

function splitFrontmatter(raw: string): {
	frontmatter: Record<string, unknown>;
	body: string;
} {
	const match = FRONTMATTER_RE.exec(raw);
	if (!match) return { frontmatter: {}, body: raw };
	try {
		const parsed = parseYaml(match[1] ?? '');
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return {
				frontmatter: parsed as Record<string, unknown>,
				body: raw.slice(match[0].length)
			};
		}
	} catch {
		// Invalid YAML: render the document as-is instead of swallowing content.
	}
	return { frontmatter: {}, body: raw };
}

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ASSET_PATH_RE = new RegExp(
	`/(?:w/[^/\\s"'?#]+/_assets|_api/assets)/(${UUID_SOURCE})(?:[/?#"']|$)`,
	'i'
);
const HTML_ASSET_RE = new RegExp(
	`(?:/_api/assets/|/w/[^/\\s"'<>]+/_assets/|(?:\\./|/)?_api/assets/)(${UUID_SOURCE})`,
	'gi'
);
const HTML_HREF_RE = /\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

function createUniqueSlug(text: string, counts: Map<string, number>): string {
	const base = slugifyTitle(text) || 'section';
	const seen = counts.get(base) ?? 0;
	counts.set(base, seen + 1);
	return seen === 0 ? base : `${base}-${seen}`;
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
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

function extractMdastHeadingText(node: MdNode): string {
	const parts: string[] = [];
	const stack: MdNode[] = [];
	const children = node.children ?? [];
	for (let index = children.length - 1; index >= 0; index -= 1) {
		stack.push(children[index]!);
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
		if (
			current.type === 'html' ||
			current.type === 'image' ||
			current.type === 'imageReference' ||
			current.type === 'linkReference'
		) {
			if (current.type === 'linkReference' && current.children) {
				for (let index = current.children.length - 1; index >= 0; index -= 1) {
					stack.push(current.children[index]!);
				}
			}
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
	return normalizeMarkdownPlainText(parts.join(''));
}

function escapeBareAmpersands(raw: string): string {
	return raw.replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);)/gi, '&amp;');
}

function extractSlugText(node: MdNode, source: string): string {
	const parts: string[] = [];
	const stack: MdNode[] = [];
	const children = node.children ?? [];
	for (let index = children.length - 1; index >= 0; index -= 1) {
		stack.push(children[index]!);
	}
	let usedSource = false;
	while (stack.length > 0) {
		const current = stack.pop()!;
		if (current.type === 'text') {
			const start = current.position?.start.offset;
			const end = current.position?.end.offset;
			if (typeof start === 'number' && typeof end === 'number' && end >= start) {
				parts.push(escapeBareAmpersands(source.slice(start, end)));
				usedSource = true;
			} else if (typeof current.value === 'string') {
				parts.push(escapeBareAmpersands(current.value));
			}
			continue;
		}
		if (current.type === 'inlineCode' || current.type === 'inlineMath' || current.type === 'math') {
			if (typeof current.value === 'string') parts.push(current.value);
			continue;
		}
		if (
			current.type === 'html' ||
			current.type === 'image' ||
			current.type === 'imageReference'
		) {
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
	if (!usedSource && parts.length === 0) return extractMdastHeadingText(node);
	return normalizeMarkdownPlainText(parts.join(''));
}

function extractMdastText(node: MdNode): string {
	const parts: string[] = [];
	const stack: MdNode[] = [node];
	while (stack.length > 0) {
		const current = stack.pop()!;
		if (current.type === 'text' || current.type === 'inlineCode') {
			if (typeof current.value === 'string') parts.push(current.value);
			continue;
		}
		if (current.type === 'html' || current.type === 'image' || current.type === 'imageReference') {
			continue;
		}
		if (current.children) {
			for (let index = current.children.length - 1; index >= 0; index -= 1) {
				stack.push(current.children[index]!);
			}
		}
	}
	return normalizeMarkdownPlainText(parts.join(''));
}

function normalizeInternalPath(rawPath: string): string | null {
	const trimmed = rawPath.trim();
	if (!trimmed || trimmed.startsWith('//')) return null;
	const withoutSuffix = trimmed.split('#')[0]?.split('?')[0] ?? '';
	if (!withoutSuffix.startsWith('/')) return null;
	let decoded = withoutSuffix;
	try {
		decoded = decodeURIComponent(withoutSuffix);
	} catch {
		// Keep raw path for validation below.
	}
	if (decoded.startsWith('/_') || decoded === '/_') return null;
	const segments = decoded.split('/').filter(Boolean);
	return segments.length > 0 ? segments.join('/') : '';
}

function classifyHref(
	rawHref: string,
	workspaceSlug?: string
): { kind: ContentLinkKind; targetPath?: string; assetId?: string } {
	const href = rawHref.trim();
	if (!href) return { kind: 'other' };
	const assetMatch = ASSET_PATH_RE.exec(href);
	if (assetMatch) {
		const assetId = assetMatch[1]!.toLowerCase();
		if (/^https?:\/\//i.test(href) || href.startsWith('/') || href.startsWith('./') || href.startsWith('../')) {
			return { kind: 'asset', assetId };
		}
	}
	if (href.startsWith('#')) return { kind: 'anchor' };
	if (/^https?:\/\//i.test(href)) return { kind: 'external' };
	if (/^(?:mailto:|tel:|data:|javascript:)/i.test(href)) return { kind: 'other' };
	if (!href.startsWith('/') || href.startsWith('//')) return { kind: 'other' };

	// Public docs rewrite internal links to /w/<workspace>/<path>.
	const publicPrefix = workspaceSlug
		? `/w/${encodeURIComponent(workspaceSlug)}/`
		: '';
	const pathPart =
		publicPrefix && href.startsWith(publicPrefix)
			? `/${href.slice(publicPrefix.length)}`
			: href;
	const targetPath = normalizeInternalPath(pathPart);
	if (targetPath) return { kind: 'internal', targetPath };
	return { kind: 'other' };
}

function addLink(
	analysis: PipelineAnalysis,
	rawHref: string,
	text: string,
	options: RenderMarkdownOptions,
	indexAsset = true
): void {
	const href = rawHref.trim();
	if (!href) return;
	const classified = classifyHref(href, options.workspaceSlug);
	if (indexAsset && classified.assetId) analysis.assetIds.add(classified.assetId);
	const link: ContentLink = {
		kind: classified.kind,
		href,
		text,
		...(classified.targetPath !== undefined ? { targetPath: classified.targetPath } : {})
	};
	const key = `${link.kind}|${link.href}|${link.targetPath ?? ''}`;
	if (!analysis.linkKeys.has(key)) {
		analysis.linkKeys.add(key);
		// Preserve Card hrefs even if link text differs; keep first occurrence label.
		analysis.links.push(link);
	}
}

function addRawHtmlAssetsAndLinks(
	analysis: PipelineAnalysis,
	rawHtml: string,
	options: RenderMarkdownOptions
): void {
	// HTML comments are inert; never index asset refs/links from commented markup.
	if (rawHtml.trimStart().startsWith('<!--')) return;
	for (const match of rawHtml.matchAll(HTML_ASSET_RE)) {
		const id = match[1]?.toLowerCase();
		if (id && isValidUuid(id)) analysis.assetIds.add(id);
	}
	for (const match of rawHtml.matchAll(HTML_HREF_RE)) {
		const href = match[1] ?? match[2] ?? match[3] ?? '';
		if (!href) continue;
		// Anchors in raw HTML participate in the link graph and asset detection.
		addLink(analysis, href, '', options);
	}
}

function annotateMdast(
	root: MdNode,
	state: PipelineState,
	options: RenderMarkdownOptions,
	renderNesting: number,
	source: string
): void {
	const wrapperTracker = createHtmlWrapperTracker();

	const visitChildren = (children: MdNode[], inBlock: boolean, isRoot: boolean): void => {
		for (const child of children) {
			if (child.type === 'html') {
				if (isRoot) wrapperTracker.write(child.value ?? '');
				continue;
			}
			if (child.type === 'heading') {
				const depth = Math.max(1, Math.min(6, child.depth ?? 1));
				const auditText = extractMdastHeadingText(child);
				const slugText = extractSlugText(child, source);
				const id = createUniqueSlug(slugText, state.slugCounts);
				const topLevel =
					!inBlock && renderNesting === 0 && wrapperTracker.depth() === 0;
				child.data = {
					...(child.data ?? {}),
					hProperties: {
						...((child.data?.hProperties as Record<string, unknown> | undefined) ?? {}),
						id
					}
				};
				state.headingAudit.push({ depth, id, text: auditText, topLevel });
				if (topLevel && depth >= 2 && depth <= 4) {
					state.toc.push({ id, text: auditText, depth });
				}
				continue;
			}
			const childChildren = child.children;
			if (!childChildren || childChildren.length === 0) continue;
			const childInBlock =
				inBlock ||
				child.type === 'blockquote' ||
				child.type === 'list' ||
				child.type === 'listItem' ||
				child.type === 'table' ||
				child.type === 'tableRow' ||
				child.type === 'tableCell';
			visitChildren(childChildren, childInBlock, false);
		}
	};
	visitChildren(root.children ?? [], false, true);
}

function isSourceDisplayMath(node: MdNode, source: string): boolean {
	const start = node.position?.start.offset;
	const end = node.position?.end.offset;
	if (typeof start !== 'number' || typeof end !== 'number') return false;
	return source.slice(start, end).trim().startsWith('$$');
}

function transformMdast(
	root: MdNode,
	state: PipelineState,
	options: RenderMarkdownOptions,
	source: string
): void {
	// Inline/display math -> KaTeX HTML nodes.
	visit(root as never, (node: unknown, index: number | undefined, parent: unknown) => {
		const current = node as MdNode;
		const parentNode = parent as ParentNode | undefined;
		if (!parentNode || index === undefined || !parentNode.children) return;
		if (current.type === 'inlineMath') {
			if (isSourceDisplayMath(current, source)) {
				parentNode.children[index] = {
					type: 'html',
					value: `<div class="wiki-katex-display my-4 overflow-x-auto">${renderKatexHtml(current.value ?? '', true)}</div>`
				};
			} else {
				parentNode.children[index] = {
					type: 'html',
					value: `<span class="wiki-katex-inline">${renderKatexHtml(current.value ?? '', false)}</span>`
				};
			}
			return;
		}
		if (current.type === 'math') {
			parentNode.children[index] = {
				type: 'html',
				value: `<div class="wiki-katex-display my-4 overflow-x-auto">${renderKatexHtml(current.value ?? '', true)}</div>`
			};
			return;
		}
		if (current.type === 'code') {
			const special = renderSpecialCodeBlock(current.lang ?? undefined, current.value ?? '', Boolean(options.publicDocs));
			parentNode.children[index] = special
				? { type: 'html', value: special }
				: {
						type: 'html',
						value: renderHighlightedCodeBlock(
							current.value ?? '',
							current.lang,
							current.meta
						)
					};
		}
	}) as never;

	// Collect link graph + referenced asset IDs from the same AST.
	const definitions = new Map<string, string>();
	visit(root as never, (node: unknown) => {
		const current = node as MdNode;
		if (current.type === 'definition' && current.identifier && current.url) {
			const key = current.identifier.trim().toLowerCase();
			if (key && !definitions.has(key)) definitions.set(key, current.url);
		}
	}) as never;

	visit(root as never, (node: unknown) => {
		const current = node as MdNode;
		if (current.type === 'link' || current.type === 'image') {
			const text =
				current.type === 'link'
					? extractMdastText(current)
					: typeof current.alt === 'string'
						? current.alt
						: '';
			let indexAsset = true;
			if (current.type === 'link') {
				const start = current.position?.start?.offset;
				const end = current.position?.end?.offset;
				const raw =
					typeof start === 'number' && typeof end === 'number'
						? source.slice(start, end).trim()
						: '';
				const url = current.url ?? '';
				// GFM bare-URL autolinks in prose are not authored asset/link references.
				if (raw && (raw === url || raw === `<${url}>`)) indexAsset = false;
			}
			addLink(state.analysis, current.url ?? '', text, options, indexAsset);
		} else if (current.type === 'linkReference' || current.type === 'imageReference') {
			const key = (current.identifier ?? current.label ?? '').trim().toLowerCase();
			const url = definitions.get(key) ?? '';
			if (url) {
				const text =
					current.type === 'linkReference'
						? extractMdastText(current)
						: typeof current.alt === 'string'
							? current.alt
							: '';
				addLink(state.analysis, url, text, options);
			}
		} else if (current.type === 'html') {
			addRawHtmlAssetsAndLinks(state.analysis, current.value ?? '', options);
		}
	}) as never;
}

function decodeNonAsciiPercent(value: string): string {
	return value.replace(/(?:%[89A-Fa-f][0-9A-Fa-f])+/g, (sequence) => {
		try {
			const decoded = decodeURIComponent(sequence);
			return /[^\x00-\x7f]/.test(decoded) ? decoded : sequence;
		} catch {
			return sequence;
		}
	});
}

function renderMdastToHtml(root: MdNode): string {
	const preserveUnicodeUrls = () => (tree: unknown) => {
		visit(tree as never, 'element', (node: unknown) => {
			const element = node as { properties?: Record<string, unknown> };
			const properties = element.properties;
			if (!properties) return;
			for (const key of ['href', 'src']) {
				const value = properties[key];
				if (typeof value === 'string') {
					properties[key] = decodeNonAsciiPercent(value);
				}
			}
		});
	};
	const processor = unified()
		.use(remarkRehype, { allowDangerousHtml: true })
		.use(preserveUnicodeUrls)
		.use(rehypeStringify, { allowDangerousHtml: true });
	const hast = processor.runSync(root as never);
	return String(processor.stringify(hast as never));
}

const PLAIN_ALLOWED_COMPONENT_TAGS = new Set([
	'Callout',
	'Steps',
	'Step',
	'Tabs',
	'Tab',
	'CodeGroup',
	'CardGroup',
	'Card',
	'Accordion',
	'AccordionItem'
]);
const PLAIN_SNIPPET_REF_RE =
	/\{\{\s*snippet\s*:\s*([A-Za-z0-9_\-/]+)\s*\}\}|<Snippet\b([^>]*?)(?:\/>|>\s*<\/Snippet>)/g;
const DANGEROUS_RAW_HTML_BLOCK_RE =
	/<(script|style|iframe|object|embed|svg|math|template|noscript|form|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DANGEROUS_RAW_HTML_TAG_RE =
	/<\/?\s*(?:script|style|iframe|object|embed|svg|math|template|noscript|form|textarea|title)\b[^>]*>/gi;

function isEscapedAtText(text: string, index: number): boolean {
	let backslashes = 0;
	for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) {
		backslashes += 1;
	}
	return backslashes % 2 === 1;
}

function collectPlainProtectedRanges(markdown: string): MarkdownProtectedRange[] {
	const parsed = parseMarkdownAst(markdown, { enforceNodeLimit: false, enforceSizeLimit: false });
	if (!parsed.ok) return [];
	const ranges: MarkdownProtectedRange[] = [];
	const visit = (node: MarkdownAstNode): void => {
		const type = node.type;
		if (type === 'code' || type === 'inlineCode' || type === 'math' || type === 'inlineMath') {
			const start = node.position?.start?.offset;
			const end = node.position?.end?.offset;
			if (typeof start === 'number' && typeof end === 'number' && end > start) {
				ranges.push({ start, end });
			}
		}
		for (const child of node.children ?? []) visit(child);
	};
	visit(parsed.root);
	return ranges;
}

function applyOutsideProtectedRanges(
	markdown: string,
	ranges: readonly MarkdownProtectedRange[],
	transform: (segment: string, startOffset: number) => string
): string {
	if (ranges.length === 0) return transform(markdown, 0);
	let output = '';
	let cursor = 0;
	for (const range of ranges) {
		const start = Math.max(cursor, Math.min(markdown.length, range.start));
		const end = Math.max(start, Math.min(markdown.length, range.end));
		if (start > cursor) output += transform(markdown.slice(cursor, start), cursor);
		output += markdown.slice(start, end);
		cursor = end;
	}
	if (cursor < markdown.length) output += transform(markdown.slice(cursor), cursor);
	return output;
}

interface PlainSnippetBudgetState {
	refs: number;
	bytes: number;
}

function parsePlainSnippetName(attrsRaw: string): string {
	const match = /\b(?:name|snippet|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i.exec(attrsRaw);
	return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
}

function resolvePlainSnippet(
	nameRaw: string,
	snippets: Record<string, string>,
	depth: number,
	stack: readonly string[],
	budget: PlainSnippetBudgetState
): string {
	const name = nameRaw.trim();
	if (!name || !/^[A-Za-z0-9_\-/]+$/.test(name)) return '';
	if (name === 'constructor' || name === 'prototype' || name === '__proto__') return '';
	if (depth >= 16 || stack.includes(name)) return '';
	if (!Object.hasOwn(snippets, name)) return '';
	const content = snippets[name];
	if (typeof content !== 'string') return '';
	const bytes = Buffer.byteLength(content, 'utf8');
	if (budget.refs >= 100 || budget.bytes + bytes > 1_000_000) return '';
	budget.refs += 1;
	budget.bytes += bytes;
	return expandPlainSnippets(content, snippets, depth + 1, [...stack, name], budget);
}

function expandPlainSnippets(
	markdown: string,
	snippets: Record<string, string>,
	depth = 0,
	stack: readonly string[] = [],
	budget: PlainSnippetBudgetState = { refs: 0, bytes: 0 }
): string {
	const ranges = collectPlainProtectedRanges(markdown);
	return applyOutsideProtectedRanges(markdown, ranges, (segment) =>
		segment.replace(
			PLAIN_SNIPPET_REF_RE,
			(match, braceName: string | undefined, attrs: string | undefined, offset: number) => {
				if (isEscapedAtText(segment, offset)) return match;
				const name = braceName ?? parsePlainSnippetName(attrs ?? '');
				return resolvePlainSnippet(name, snippets, depth, stack, budget);
			}
		)
	);
}

function rewritePlainAssetUrl(rawUrl: string, options: RenderMarkdownOptions): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) return rawUrl;
	if (/^(?:javascript|vbscript|data:text\/html)/i.test(trimmed)) return '#';
	if (options.publicDocs && options.workspaceSlug) {
		const reference = parsePublicAssetReference(trimmed, { siteOrigin: options.siteOrigin });
		if (reference) return buildPublicAssetPath(options.workspaceSlug, reference.assetId, reference.suffix);
	}
	return rawUrl;
}

function sanitizePlainComponentAttributes(attrsRaw: string): string {
	let attrs = attrsRaw;
	attrs = attrs.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
	attrs = attrs.replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
	attrs = attrs.replace(
		/\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
		(full, attr: string, doubleQuoted?: string, singleQuoted?: string, unquoted?: string) => {
			const value = doubleQuoted ?? singleQuoted ?? unquoted ?? '';
			if (/^\s*(?:javascript|vbscript|data:text\/html)/i.test(value)) {
				return `${attr}="#"`;
			}
			return full;
		}
	);
	return attrs.replace(/\s+$/, '');
}

function sanitizePlainMarkdownSegment(segment: string, options: RenderMarkdownOptions): string {
	let cleaned = segment;
	cleaned = cleaned.replace(DANGEROUS_RAW_HTML_BLOCK_RE, '');
	cleaned = cleaned.replace(DANGEROUS_RAW_HTML_TAG_RE, '');
	cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, '');
	cleaned = cleaned.replace(
		/<(\/?)([A-Za-z][A-Za-z0-9-]*)(\s[^<>]*?)?(\/?)>/g,
		(_match, slash: string, name: string, attrs: string | undefined, selfClose: string) => {
			if (PLAIN_ALLOWED_COMPONENT_TAGS.has(name)) {
				if (slash) return `</${name}>`;
				return `<${name}${sanitizePlainComponentAttributes(attrs ?? '')}${selfClose ? ' />' : '>'}`;
			}
			return '';
		}
	);
	cleaned = cleaned.replace(
		/(!?\[[^\]]*\]\()([^)\s]+)([^)]*\))/g,
		(full, prefix: string, url: string, suffix: string) => {
			const rewritten = rewritePlainAssetUrl(url, options);
			return rewritten === url ? full : `${prefix}${rewritten}${suffix}`;
		}
	);
	return cleaned;
}

function buildCleanPlainMarkdown(rawMarkdown: string, options: RenderMarkdownOptions): string {
	let markdown = expandPlainSnippets(rawMarkdown, options.snippets ?? {});
	const protectedAnalysis = analyzeMarkdownProtected(markdown);
	if (!protectedAnalysis.error && protectedAnalysis.ranges.length > 0) {
		markdown = rewriteWikiLinksToMarkdownWithRanges(
			markdown,
			options.publicDocs && options.workspaceSlug
				? `/w/${encodeURIComponent(options.workspaceSlug)}`
				: '',
			protectedAnalysis.ranges
		).markdown;
	} else if (!protectedAnalysis.error) {
		markdown = rewriteWikiLinksToMarkdownWithRanges(
			markdown,
			options.publicDocs && options.workspaceSlug
				? `/w/${encodeURIComponent(options.workspaceSlug)}`
				: '',
			[]
		).markdown;
	}
	const sanitizeRanges = collectPlainProtectedRanges(markdown);
	markdown = applyOutsideProtectedRanges(markdown, sanitizeRanges, (segment) =>
		sanitizePlainMarkdownSegment(segment, options)
	);
	return markdown.replace(/\r\n/g, '\n');
}

function renderHtmlInternal(
	rawMarkdown: string,
	options: RenderMarkdownOptions,
	state: PipelineState
): string {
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
	if (state.renderNesting === 0 && state.plainMarkdown === undefined) {
		state.plainMarkdown =
			options.snippets || options.publicDocs
				? buildCleanPlainMarkdown(rawMarkdown, options)
				: rewritten.markdown.replace(/\r\n/g, '\n');
	}
	const processed = processMdxComponents(rewritten.markdown, {
		snippets: options.snippets ?? {},
		depth: state.depth,
		stack: state.stack,
		budget: state.budget,
		complexityState: state.complexityState,
		protectedRanges: rewritten.protectedRanges,
		linkCollector: (href) => addLink(state.analysis, href, '', options),
		renderInner: (innerMarkdown, snippets, stack, depth, budget) =>
			renderHtmlInternal(
				innerMarkdown,
				{ ...options, snippets },
				{
					...state,
					depth,
					stack,
					budget,
					renderNesting: state.renderNesting + 1
				}
			)
	});
	if (processed.complexityError || state.complexityState.error) {
		throw new Error(
			processed.complexityError ?? state.complexityState.error ?? 'Markdown complexity error'
		);
	}
	const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
	const root = parser.parse(processed.markdown) as unknown as MdNode;
	annotateMdast(root, state, options, state.renderNesting, processed.markdown);
	transformMdast(root, state, options, processed.markdown);
	const rawHtml = renderMdastToHtml(root);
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

function createPipelineState(options: RenderMarkdownOptions): PipelineState {
	return {
		toc: [],
		slugCounts: new Map<string, number>(),
		depth: 0,
		stack: [],
		budget: createMdxBudget(),
		headingAudit: [],
		complexityState: { error: null },
		renderNesting: 0,
		analysis: { links: [], linkKeys: new Set<string>(), assetIds: new Set<string>() }
	};
}

/**
 * Unified remark/rehype content pipeline. One parse+transform pass yields:
 * sanitized HTML, plain Markdown, TOC, heading audit, heading-delimited chunks,
 * outbound link graph and referenced asset UUIDs with deterministic anchors.
 */
export function processMarkdownContent(
	rawMarkdown: string,
	options: ContentPipelineOptions = {}
): ContentPipelineResult {
	const { frontmatter, body: rawBody } = splitFrontmatter(rawMarkdown);
	const rawMarkdownBody = rawBody;
	const state = createPipelineState(options);
	let html: string;
	try {
		html = renderHtmlInternal(rawMarkdownBody, options, state);
		if (state.complexityState.error) throw new Error(state.complexityState.error);
	} catch (error) {
		const message =
			error instanceof Error && error.message ? error.message : 'Markdown rendering failed';
		state.complexityState.error = message;
		state.toc.length = 0;
		state.slugCounts.clear();
		state.headingAudit.length = 0;
		state.analysis.links.length = 0;
		state.analysis.linkKeys.clear();
		state.analysis.assetIds.clear();
		html = safeMarkdownErrorHtml(message);
	}

	const workspacePrefix =
		options.publicDocs && options.workspaceSlug
			? `/w/${encodeURIComponent(options.workspaceSlug)}`
			: '';
	const plainMarkdown =
		!state.complexityState.error && state.plainMarkdown !== undefined
			? state.plainMarkdown
			: rawMarkdownBody.replace(/\r\n/g, '\n');
	let chunks: DocChunkPlan[] = [];
	if (!state.complexityState.error && options.includeChunks !== false) {
		try {
			chunks = chunkMarkdownDocument(rawMarkdownBody, {
				maxChars: options.maxChars,
				overlapChars: options.overlapChars
			});
		} catch {
			chunks = [];
		}
	}

	return {
		html,
		frontmatter,
		markdown: plainMarkdown,
		toc: state.toc,
		headingAudit: state.headingAudit,
		headings: state.headingAudit,
		chunks,
		links: state.analysis.links,
		assetIds: [...state.analysis.assetIds],
		...(state.complexityState.error
			? { complexityError: state.complexityState.error, error: state.complexityState.error }
			: {})
	};
}

/** Render only sanitized HTML/TOC/audit (compatibility wrapper). */
export function renderMarkdownDocumentInternal(
	rawMarkdown: string,
	options: RenderMarkdownOptions = {},
	withAudit = false
): {
	html: string;
	toc: PageTocItem[];
	headings?: RenderMarkdownAuditHeading[];
	complexityError?: string;
	error?: string;
} {
	const result = processMarkdownContent(rawMarkdown, options);
	if (withAudit) {
		return {
			html: result.html,
			toc: result.toc,
			headings: result.headings,
			...(result.complexityError
				? { complexityError: result.complexityError, error: result.error }
				: {})
		};
	}
	return {
		html: result.html,
		toc: result.toc,
		...(result.complexityError
			? { complexityError: result.complexityError, error: result.error }
			: {})
	};
}
