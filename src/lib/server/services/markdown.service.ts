import type { PageTocItem } from '../../domain/page/page.types.js';
import {
	processMarkdownContent,
	renderMarkdownDocumentInternal,
	type ContentLink,
	type RenderMarkdownAuditHeading,
	type RenderMarkdownOptions
} from './content-pipeline.js';

export type { ContentLink } from './content-pipeline.js';

export interface RenderedMarkdown {
	html: string;
	frontmatter: Record<string, unknown>;
	toc: PageTocItem[];
	/** Clean plain Markdown source (wiki links normalized). */
	markdown: string;
	/** Deterministic heading-delimited chunks built from the same AST anchors. */
	chunks: ReturnType<typeof processMarkdownContent>['chunks'];
	/** Outbound link graph / referenced asset UUIDs. */
	links: ContentLink[];
	assetIds: string[];
	headings: RenderMarkdownAuditHeading[];
	/** Present when the safe fallback renderer was returned instead of parsed HTML. */
	complexityError?: string;
	error?: string;
}

export interface RenderedMarkdownWithAudit extends RenderedMarkdown {
	headings: RenderMarkdownAuditHeading[];
}

export type { RenderMarkdownOptions } from './content-pipeline.js';
export type { RenderMarkdownAuditHeading } from './content-pipeline.js';

export function renderMarkdownDocument(
	rawMarkdown: string,
	options: RenderMarkdownOptions = {}
): RenderedMarkdown {
	return processMarkdownContent(rawMarkdown, options);
}

/** Same render pipeline as renderMarkdownDocument plus the renderer's heading audit trail. */
export function renderMarkdownDocumentWithAudit(
	rawMarkdown: string,
	options: RenderMarkdownOptions = {}
): RenderedMarkdownWithAudit {
	// Keep the audit shape while using the same unified pipeline internally.
	// Validation callers only consume headings/HTML; skip chunk generation cost.
	const result = processMarkdownContent(rawMarkdown, { ...options, includeChunks: false });
	return result;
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

// Re-export for callers that want only the rendering projection.
export { renderMarkdownDocumentInternal };
