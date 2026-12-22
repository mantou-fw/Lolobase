export const MCP_AGENT_GUIDE_URI = 'wiki://_guide/agent-instructions';

export interface AgentApiEndpoint {
	method: string;
	path: string;
	description: string;
	auth: 'none' | 'bearer';
}

/** Public, agent-ready HTTP endpoints exposed by Lolobase. */
export const AGENT_API_ENDPOINTS: AgentApiEndpoint[] = [
	{
		method: 'GET',
		path: '/llms.txt',
		description:
			'Markdown link index of public wiki pages (title, canonical .md URL, description). Optional ?workspace=<slug> (default: default workspace).',
		auth: 'none'
	},
	{
		method: 'GET',
		path: '/llms-full.txt',
		description:
			'Merged full Markdown documentation for all public pages in one workspace. Supports ?workspace=<slug> (default: default workspace).',
		auth: 'none'
	},
	{
		method: 'GET',
		path: '/skill.md',
		description: 'Agent skill document describing product capabilities, public documentation endpoints, and MCP usage.',
		auth: 'none'
	},
	{
		method: 'GET',
		path: '/sitemap.xml',
		description:
			'Dynamic XML sitemap of public, published, non-excluded documentation pages across workspaces.',
		auth: 'none'
	},
	{
		method: 'GET',
		path: '/w/{workspace}/{path}.md',
		description: 'Raw Markdown for a single visibility=public page; private, workspace-only, or missing pages return 404.',
		auth: 'none'
	},
	{
		method: 'POST',
		path: '/_mcp',
		description: 'Streamable HTTP MCP JSON-RPC 2.0 endpoint (Bearer wkb_... token, workspace- and RBAC-scoped).',
		auth: 'bearer'
	},
	{
		method: 'GET',
		path: '/_mcp',
		description: 'Authenticated MCP server metadata and token scope summary.',
		auth: 'bearer'
	},
	{
		method: 'OPTIONS',
		path: '/_mcp',
		description: 'CORS preflight for MCP clients.',
		auth: 'none'
	}
];

export const MCP_SERVER_INSTRUCTIONS = [
	'You are connected to a local Wiki KB (SvelteKit + PostgreSQL) via Streamable HTTP MCP.',
	'Always inspect existing pages first (`list_pages`, `search_pages`, `get_knowledge_graph`) before creating or updating content to avoid duplicate paths and to link related articles.',
	'Page paths MUST be lowercase slash-separated slugs without a leading slash (e.g. "architecture/auth-flow", "guides/deployment").',
	'Connect related pages in the Obsidian-style Knowledge Graph using `[[path/to/page]]` or `[[path/to/page|Display Title]]` wikilinks.',
	'Supported rich Markdown blocks: Mermaid (```mermaid), KaTeX math ($...$ / $$...$$), PlantUML (```plantuml), Kroki diagrams (```graphviz, ```d2, ```erd, ```kroki:<type>), Excalidraw embeds (```excalidraw), Kanban embeds (```kanban), and Note embeds (```note).',
	'Workspace also supports lightweight Notes (`list_notes`, `create_note`, `update_note`) and multi-board Kanban task tracking (`list_kanban_boards`, `get_kanban_board`, `create_kanban_task`, `move_kanban_task`).',
	'When modifying sensitive or review-gated pages (or if your token lacks `pages:write`), use `submit_edit_proposal` so a human reviewer can approve your diff in /_reviews.',
	'Use `search_docs`, `get_page_by_slug`, `list_nav_tree`, and `list_api_endpoints` for fast, policy-filtered documentation discovery and agent-ready endpoint discovery.',
	'Public unauthenticated documentation is also available at /llms.txt, /llms-full.txt?workspace=<slug>, /skill.md, and /w/<workspace>/<path>.md (visibility=public pages only).',
	'Call `get_agent_guide` or read resource `wiki://_guide/agent-instructions` for the complete authoring playbook.'
].join('\n');

export interface McpPromptArgument {
	name: string;
	description: string;
	required?: boolean;
}

export interface McpPromptDefinition {
	name: string;
	description: string;
	arguments: McpPromptArgument[];
	buildMessages: (args: Record<string, string>) => Array<{
		role: 'user';
		content: { type: 'text'; text: string };
	}>;
}

export const MCP_PROMPTS: McpPromptDefinition[] = [
	{
		name: 'write_wiki_page',
		description: 'Research existing docs and author a well-structured Wiki KB page with wikilinks, tags, and diagrams.',
		arguments: [
			{ name: 'topic', description: 'Subject or title of the wiki page to write', required: true },
			{
				name: 'path',
				description: 'Optional target path (e.g. "guides/docker-setup"); if omitted, pick a clean folder/slug path',
				required: false
			}
		],
		buildMessages: (args) => {
			const topic = args.topic || 'the requested topic';
			const targetPath = args.path
				? `Target path: "${args.path}".`
				: 'Choose a clean lowercase hierarchical path (e.g. "guides/<slug>" or "architecture/<slug>").';
			return [
				{
					role: 'user',
					content: {
						type: 'text',
						text: [
							`Create or update a high-quality Wiki KB page about: ${topic}.`,
							targetPath,
							'',
							'Follow this workflow:',
							'1. Call `list_pages` and `search_pages` first to check existing structure, naming conventions, and related pages.',
							'2. Write clear Markdown with headings, concise summary, and `[[path/to/related]]` wikilinks to existing pages so the Knowledge Graph connects properly.',
							'3. Include a ```mermaid or ```plantuml diagram if the topic involves architecture, flows, or state transitions.',
							'4. Assign 2-5 concise lowercase tags and a short `description`.',
							'5. Call `create_page` (or `update_page` / `submit_edit_proposal` if updating an existing page).'
						].join('\n')
					}
				}
			];
		}
	},
	{
		name: 'link_knowledge_graph',
		description: 'Analyze the Knowledge Graph for orphan pages or missing links and strengthen cross-references.',
		arguments: [
			{
				name: 'focus_path',
				description: 'Optional page path or folder prefix to focus on',
				required: false
			}
		],
		buildMessages: (args) => {
			const scopeNote = args.focus_path
				? `Focus especially on pages under "${args.focus_path}".`
				: 'Inspect the entire workspace graph.';
			return [
				{
					role: 'user',
					content: {
						type: 'text',
						text: [
							'Inspect and improve the Wiki KB Knowledge Graph connectivity.',
							scopeNote,
							'',
							'Follow this workflow:',
							'1. Call `get_knowledge_graph` and `list_pages` to find orphan pages (0 edges) or broken links.',
							'2. Read candidate pages with `get_page`.',
							'3. Propose or add natural `[[target/path|Label]]` wikilinks in a "Related Pages" section or inline prose using `update_page` or `submit_edit_proposal`.',
							'4. Summarize the new connections added.'
						].join('\n')
					}
				}
			];
		}
	},
	{
		name: 'propose_page_update',
		description: 'Safely review an existing wiki page and submit a pending edit proposal for human approval.',
		arguments: [
			{ name: 'path', description: 'Exact path of the wiki page to update (e.g. "guides/getting-started")', required: true },
			{ name: 'goal', description: 'What should be improved, fixed, or added', required: true }
		],
		buildMessages: (args) => [
			{
				role: 'user',
				content: {
					type: 'text',
					text: [
						`Review the wiki page at "/${args.path || 'home'}" and propose an edit for: ${args.goal || 'clarity and accuracy'}.`,
						'',
						'Follow this workflow:',
						`1. Call \`get_page\` with path "${args.path || 'home'}" and \`get_page_comments\` to see existing context and open review notes.`,
						'2. Preserve existing valid `[[wikilinks]]`, tags, and diagrams unless the goal specifically changes them.',
						'3. Submit the revision via `submit_edit_proposal` with a concise `changeSummary` so reviewers can approve the diff in /_reviews.'
					].join('\n')
				}
			}
		]
	}
];

export function buildWikiKbSkillMarkdown(endpointUrl = 'http://localhost:3000/_mcp'): string {
	return `---
name: wiki-kb
description: Read, search, author, and organize documentation in the local Wiki KB via its Streamable HTTP MCP server. Use whenever you need to look up internal knowledge, create or update wiki pages, link articles in the Knowledge Graph, or submit edit proposals.
---

# Wiki KB MCP Authoring & Usage Skill

Endpoint: \`${endpointUrl}\` (Streamable HTTP JSON-RPC 2.0, Bearer token auth).

## 1. Core Workflow (Read Before Write)

1. **Discover first**: Call \`list_pages\` or \`search_pages\` before creating a page so you match existing folder prefixes and avoid duplicates.
2. **Inspect full content**: Call \`get_page\` before editing so you never accidentally drop existing sections, tags, or \`[[wikilinks]]\`.
3. **Check Graph & Tags**: Call \`get_knowledge_graph\` and \`list_tags\` to reuse canonical tags and link related articles.
4. **Respect Review Policy**:
   - Use \`create_page\` / \`update_page\` for direct edits when your token holds \`mcp:write\` + \`pages:write\`.
   - Use \`submit_edit_proposal\` (requires \`mcp:write\` + \`approvals:submit\`) when proposing changes for human review in \`/_reviews\`.
   - Use \`add_comment\` (supports optional \`selectedText\` for inline annotations) to leave feedback without modifying page content.

## 2. Path & Structure Conventions

- Paths MUST be lowercase, slash-separated slugs with **no leading slash** and **no file extension**:
  - Good: \`architecture/postgresql\`, \`guides/proxmox-deploy\`, \`runbooks/incident-response\`
  - Bad: \`/Guides/Deploy.md\`, \`my page\`
- Always include:
  - Concise \`title\`
  - Short 1-sentence \`description\` (shown in search & listings)
  - 2–5 lowercase \`tags\` (e.g. \`["architecture", "postgresql", "mcp"]\`)
  - Clear H2/H3 Markdown headings (automatically powers the right-hand Table of Contents)

## 3. Connecting the Knowledge Graph (\`[[wikilinks]]\`)

The Wiki KB automatically indexes \`[[...]]\` links into PostgreSQL \`page_links\` rows for \`/_graph\`:

- Link by exact path: \`[[architecture/postgresql]]\`
- Link with custom label: \`[[architecture/postgresql|PostgreSQL Storage Architecture]]\`
- Whenever creating a new page, link at least 1–2 related existing pages (e.g. inline or in a \`## Related Pages\` section) so it does not become an orphan node.

## 4. Rich Diagrams, Math & Canvas Syntax

| Format | Markdown Syntax |
| --- | --- |
| **Mermaid** | \`\`\`mermaid ... \`\`\` |
| **KaTeX Inline / Block** | \`$E = mc^2$\` or \`$$ ... $$\` or \`\`\`katex ... \`\`\` |
| **PlantUML** | \`\`\`plantuml ... \`\`\` |
| **Kroki** | \`\`\`graphviz\`, \`\`\`d2\`, \`\`\`erd\`, or \`\`\`kroki:<diagram-type>\` |
| **Excalidraw Embed** | \`\`\`excalidraw\` containing a saved drawing ID |
| **Kanban Board Embed** | \`\`\`kanban\` containing a Kanban board UUID |
| **Note Embed** | \`\`\`note\` containing a note UUID |

## 5. Available MCP Tools Reference

- **Read**: \`get_agent_guide\`, \`list_pages\`, \`search_pages\`, \`get_page\`, \`search_docs\`, \`get_page_by_slug\`, \`list_nav_tree\`, \`list_api_endpoints\`, \`list_tags\`, \`get_knowledge_graph\`, \`get_page_comments\`, \`list_notes\`, \`get_note\`, \`list_kanban_boards\`, \`get_kanban_board\`
- **Write**: \`create_page\`, \`update_page\`, \`add_comment\`, \`submit_edit_proposal\`, \`create_note\`, \`update_note\`, \`delete_note\`, \`create_kanban_task\`, \`update_kanban_task\`, \`move_kanban_task\`, \`delete_kanban_task\`
- **Resources**: \`wiki://<workspace>/<path>\` and \`wiki://_guide/agent-instructions\`
- **Prompts**: \`write_wiki_page\`, \`link_knowledge_graph\`, \`propose_page_update\`
`;
}
