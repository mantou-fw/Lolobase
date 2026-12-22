export function encodePagePathForUrl(pagePath: string): string {
	return pagePath
		.split('/')
		.filter(Boolean)
		.map((segment) => encodeURIComponent(segment))
		.join('/');
}

/** Canonical raw Markdown URL for a page in the given workspace. */
export function buildRawMarkdownUrl(workspaceSlug: string, pagePath: string): string {
	const workspace = encodeURIComponent(workspaceSlug.trim());
	const path = encodePagePathForUrl(pagePath);
	return `/w/${workspace}/${path}.md`;
}

export function buildMarkdownDownloadName(pagePath: string): string {
	return `${pagePath.replace(/\//g, '-')}.md`;
}
