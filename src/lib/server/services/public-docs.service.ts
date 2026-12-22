import { isValidPagePath, isValidSegment, normalizePagePath, normalizeSegment } from '../../domain/page/page-path.js';
import { buildRawMarkdownUrl } from '../../domain/page/page-markdown.js';
import { AGENT_API_ENDPOINTS, MCP_PROMPTS, buildWikiKbSkillMarkdown } from '../../domain/mcp/mcp-guide.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import {
	findPublicPageByPath,
	listPublicPages,
	type PublicPageRecord
} from '../repositories/page.repo.js';

export const PUBLIC_DOCS_CACHE_CONTROL = 'public, max-age=300, s-maxage=600';
export const PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE = 'text/markdown; charset=utf-8';
export const PUBLIC_DOCS_TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8';

/**
 * Resolve an optional ?workspace= query value to a safe, single tenant slug.
 * Missing/empty defaults to the default workspace; invalid slugs become an
 * empty string so callers return an empty result instead of scanning tenants.
 */
export function resolvePublicWorkspaceSlug(raw?: string | null): string {
	const normalized = normalizeSegment(raw ?? '');
	if (!normalized) return DEFAULT_WORKSPACE_SLUG;
	return isValidSegment(normalized) ? normalized : '';
}

function trimOrigin(origin: string | undefined): string {
	return (origin ?? '').trim().replace(/\/+$/, '');
}

function collapseWhitespace(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

function escapeMarkdownLabel(value: string): string {
	return collapseWhitespace(value).replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function buildPageUrl(origin: string, workspaceSlug: string, pagePath: string): string {
	const relative = buildRawMarkdownUrl(workspaceSlug, pagePath);
	return `${trimOrigin(origin)}${relative}`;
}

export async function getPublicPages(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicPageRecord[]> {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	if (!slug) return [];
	return listPublicPages(slug);
}

export async function getPublicPageMarkdown(
	pagePath: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<string | null> {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	const normalizedPath = normalizePagePath(pagePath);
	if (!slug || !normalizedPath || !isValidPagePath(normalizedPath)) return null;
	const page = await findPublicPageByPath(normalizedPath, slug);
	return page ? page.content : null;
}

export async function findPublicPageRecord(
	pagePath: string,
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG
): Promise<PublicPageRecord | null> {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	const normalizedPath = normalizePagePath(pagePath);
	if (!slug || !normalizedPath || !isValidPagePath(normalizedPath)) return null;
	return findPublicPageByPath(normalizedPath, slug);
}

/** Markdown link index for all visibility=public pages in one workspace. */
export async function buildLlmsTxt(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	origin = ''
): Promise<string> {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	const pages = slug ? await listPublicPages(slug) : [];
	const lines: string[] = [
		'# Lolobase Wiki',
		'',
		'> Public documentation index for AI agents and LLM tools.',
		''
	];
	if (slug) lines.push(`Workspace: \`${slug}\``, '');
	if (pages.length === 0) {
		lines.push('_No public pages are available in this workspace._', '');
		return lines.join('\n');
	}
	lines.push('## Pages', '');
	for (const page of pages) {
		const title = escapeMarkdownLabel(page.title || page.path);
		const url = buildPageUrl(origin, slug, page.path);
		const description = collapseWhitespace(page.description);
		lines.push(description ? `- [${title}](${url}): ${description}` : `- [${title}](${url})`);
	}
	lines.push('');
	return lines.join('\n');
}

/** Merged full Markdown for all visibility=public pages in one workspace. */
export async function buildLlmsFullTxt(
	workspaceSlug: string = DEFAULT_WORKSPACE_SLUG,
	origin = ''
): Promise<string> {
	const slug = resolvePublicWorkspaceSlug(workspaceSlug);
	const pages = slug ? await listPublicPages(slug) : [];
	const lines: string[] = [
		'# Lolobase Wiki - Full Documentation',
		'',
		'> Merged Markdown documentation for AI agents and LLM tools.',
		''
	];
	if (slug) lines.push(`Workspace: \`${slug}\``, '');
	if (pages.length === 0) {
		lines.push('_No public pages are available in this workspace._', '');
		return lines.join('\n');
	}
	for (const page of pages) {
		const url = buildPageUrl(origin, slug, page.path);
		lines.push(
			'---',
			'',
			`# ${collapseWhitespace(page.title) || page.path}`,
			''
		);
		if (collapseWhitespace(page.description)) {
			lines.push(`> ${collapseWhitespace(page.description)}`, '');
		}
		lines.push(`Source: [${page.path}](${url})`, '', page.content.trimEnd(), '');
	}
	return lines.join('\n');
}

/** Product, public documentation endpoint, and MCP usage guide served at /skill.md. */
export function buildSkillMarkdown(origin = ''): string {
	const base = trimOrigin(origin) || 'http://localhost:3000';
	const endpointLines = AGENT_API_ENDPOINTS.map((endpoint) => {
		const auth = endpoint.auth === 'bearer' ? 'Bearer `wkb_...` token required' : 'No authentication required';
		const path =
			endpoint.method === 'GET' && endpoint.path === '/_mcp'
				? `${base}/_mcp`
				: endpoint.path === '/_mcp'
					? '/_mcp'
					: endpoint.path === '/w/{workspace}/{path}.md'
						? '/w/{workspace}/{path}.md'
						: `${base}${endpoint.path}`;
		return `- \`${endpoint.method} ${path}\` - ${endpoint.description} (${auth})`;
	}).join('\n');

	return `# Lolobase Agent Skill

Lolobase is a local-first Wiki Knowledge Base backed by SvelteKit and PostgreSQL. It stores Markdown pages in hierarchical path slugs, renders Mermaid/KaTeX/PlantUML/Kroki diagrams and Excalidraw embeds, links pages through \`[[wikilinks]]\` and a Knowledge Graph, keeps version history, comments, inline annotations, edit approvals, tags, lightweight notes, Kanban boards, and workspace-scoped RBAC.

## Product Capabilities

- **Public documentation for agents**: read-only, unauthenticated Markdown endpoints expose only \`visibility=public\` pages in one workspace.
- **Workspace isolation**: every public endpoint is scoped to the \`default\` workspace unless an explicit valid \`?workspace=<slug>\` is supplied; private/internal metadata and secrets are never returned.
- **Canonical Markdown**: each public page has a raw \`.md\` URL; all non-public or missing pages return a uniform \`404\` response.
- **MCP for AI agents**: Streamable HTTP JSON-RPC 2.0 server at \`${base}/_mcp\` with scoped bearer tokens, workspace isolation, RBAC visibility rules, page rules, resources, prompts, and authoring tools.
- **Rich authoring**: Markdown, \`[[path/to/page]]\` wikilinks, Mermaid, KaTeX, PlantUML, Kroki diagrams, Excalidraw, Kanban/Note embeds, tags, history/diffs, comments, and approvals.

## Public Documentation Endpoints

${endpointLines}

### Usage Examples

\`\`\`bash
curl -s ${base}/llms.txt
curl -s "${base}/llms-full.txt?workspace=${DEFAULT_WORKSPACE_SLUG}"
curl -s ${base}/skill.md
curl -s ${base}/w/${DEFAULT_WORKSPACE_SLUG}/<page/path>.md
\`\`\`

### MCP Endpoint

- URL: \`${base}/_mcp\`
- Transport: Streamable HTTP JSON-RPC 2.0 (POST JSON-RPC requests, \`Authorization: Bearer wkb_...\`).
- Issue a token in \`${base}/_tokens\`; plaintext tokens are shown once and stored as SHA-256 hashes.
- Token scopes and the owner's live workspace RBAC role are both enforced on every call.
- Recommended discovery flow: \`list_api_endpoints\`, \`list_nav_tree\`, \`search_docs\`, \`get_page_by_slug\`, \`get_agent_guide\`, then read/write tools as permitted.

## MCP Usage Guide

1. **Connect** an MCP client (Claude Code, Cursor, VS Code, or custom HTTP client) to \`${base}/_mcp\` with \`Authorization: Bearer <your wkb_ token>\`.
2. **Discover** available tools with \`tools/list\` and read the server instructions or call \`get_agent_guide\`.
3. **Read before write**: use \`list_nav_tree\`, \`search_docs\`, \`list_pages\`, \`search_pages\`, \`get_page_by_slug\`, \`get_page\`, \`get_knowledge_graph\`, and \`list_api_endpoints\`. All reads enforce the token workspace, visibility, and RBAC page rules.
4. **Author**: use \`create_page\` / \`update_page\` (requires \`mcp:write\` + \`pages:write\`), \`add_comment\`, notes tools, Kanban tools, or \`submit_edit_proposal\` for human review in \`${base}/_reviews\`.
5. **Paths**: lowercase slash-separated slugs without a leading slash or extension (for example \`guides/getting-started\`). Use \`[[target/path|Label]]\` to connect graph edges.

### MCP Tools

- **Read**: ${MCP_TOOL_READ_LIST}
- **Write**: ${MCP_TOOL_WRITE_LIST}
- **Prompts**: ${MCP_PROMPTS.map((prompt) => `\`${prompt.name}\``).join(', ')}
- **Resources**: \`wiki://<workspace>/<path>\` and \`wiki://_guide/agent-instructions\`

### Authoring Playbook

${buildWikiKbSkillMarkdown(`${base}/_mcp`)}
`;
}

const MCP_TOOL_READ_LIST =
	'\`get_agent_guide\`, \`list_pages\`, \`search_pages\`, \`get_page\`, \`search_docs\`, \`get_page_by_slug\`, \`list_nav_tree\`, \`list_api_endpoints\`, \`list_tags\`, \`get_knowledge_graph\`, \`get_page_comments\`, \`list_notes\`, \`get_note\`, \`list_kanban_boards\`, \`get_kanban_board\`';

const MCP_TOOL_WRITE_LIST =
	'\`create_page\`, \`update_page\`, \`add_comment\`, \`submit_edit_proposal\`, \`create_note\`, \`update_note\`, \`delete_note\`, \`create_kanban_task\`, \`update_kanban_task\`, \`move_kanban_task\`, \`delete_kanban_task\`';
