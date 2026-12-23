import { buildRawMarkdownUrl } from '../page/page-markdown.js';

/**
 * Contextual page-menu link builders (E4.3.1). Everything here is pure and
 * CSP-safe: links are constructed from fixed https/IDE schemes with the page
 * URL, workspace slug and page path percent-encoded, so no manifest or page
 * content can ever inject `javascript:`/`data:` URLs or markup.
 */
export interface PublicPageActionLinks {
	/** Root-relative raw Markdown endpoint for the current page. */
	markdownUrl: string;
	/** Root-relative anonymous MCP endpoint for the workspace. */
	mcpPath: string;
	/** Absolute anonymous MCP endpoint (remote HTTP MCP config). */
	mcpUrl: string;
	chatgptUrl: string;
	claudeUrl: string;
	perplexityUrl: string;
	cursorUrl: string;
	vscodeUrl: string;
}

export const PUBLIC_ACTION_HTTP_SCHEMES = ['http:', 'https:'] as const;
export const PUBLIC_ACTION_IDE_SCHEMES = ['cursor:', 'vscode:'] as const;

/** True when `raw` is a well-formed URL using one of the explicitly allowed schemes. */
export function isSafePublicActionUrl(
	raw: string,
	allowedSchemes: readonly string[]
): boolean {
	const trimmed = (raw ?? '').trim();
	if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return false;
	try {
		const parsed = new URL(trimmed);
		if (!allowedSchemes.includes(parsed.protocol)) return false;
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			if (!parsed.hostname || parsed.username || parsed.password) return false;
		}
		return true;
	} catch {
		return false;
	}
}

function safeHttpUrl(raw: string): string {
	return isSafePublicActionUrl(raw, PUBLIC_ACTION_HTTP_SCHEMES) ? raw.trim() : '';
}

function base64Utf8(value: string): string {
	const bytes = new TextEncoder().encode(value);
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

export function buildPublicMcpPath(workspaceSlug: string): string {
	return `/w/${encodeURIComponent(workspaceSlug.trim())}/mcp`;
}

function buildAbsoluteMcpUrl(workspaceSlug: string, siteOrigin: string): string {
	const origin = safeHttpUrl(siteOrigin);
	const path = buildPublicMcpPath(workspaceSlug);
	return origin ? new URL(path, origin).toString() : path;
}

/**
 * Build every contextual action target. `pageUrl` should be the canonical
 * absolute page URL; anything that is not http(s) is dropped rather than
 * embedded in an external prompt link.
 */
export function buildPublicPageActionLinks(input: {
	workspaceSlug: string;
	pagePath: string;
	pageUrl: string;
	siteOrigin?: string;
}): PublicPageActionLinks {
	const workspaceSlug = input.workspaceSlug.trim();
	const markdownUrl = buildRawMarkdownUrl(workspaceSlug, input.pagePath);
	const mcpPath = buildPublicMcpPath(workspaceSlug);
	const pageUrl = safeHttpUrl(input.pageUrl);
	const siteOrigin =
		input.siteOrigin ??
		(pageUrl
			? (() => {
					try {
						return new URL(pageUrl).origin;
					} catch {
						return '';
					}
				})()
			: '');
	const mcpUrl = buildAbsoluteMcpUrl(workspaceSlug, siteOrigin);
	const prompt = pageUrl ? `Read ${pageUrl}` : 'Read this documentation page';
	const encodedPrompt = encodeURIComponent(prompt);

	const cursorConfig = base64Utf8(JSON.stringify({ url: mcpUrl }));
	const vscodeConfig = encodeURIComponent(
		JSON.stringify({ name: 'Lolobase Docs', type: 'http', url: mcpUrl })
	);

	return {
		markdownUrl,
		mcpPath,
		mcpUrl,
		chatgptUrl: `https://chatgpt.com/?q=${encodedPrompt}`,
		claudeUrl: `https://claude.ai/new?q=${encodedPrompt}`,
		perplexityUrl: `https://www.perplexity.ai/search?q=${encodedPrompt}`,
		cursorUrl: `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(
			'Lolobase Docs'
		)}&config=${encodeURIComponent(cursorConfig)}`,
		vscodeUrl: `vscode:mcp/install?${vscodeConfig}`
	};
}
