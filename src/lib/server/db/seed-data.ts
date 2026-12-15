export interface SeedPageDefinition {
	path: string;
	title: string;
	description: string;
	icon: string;
	tags: string[];
	isPinned: boolean;
	content: string;
}

export const INITIAL_SEED_PAGES: SeedPageDefinition[] = [
	{
		path: 'home',
		title: 'Welcome to Your Local Wiki KB',
		description: 'A fast, local-first knowledge base powered by SvelteKit, SurrealDB, and shadcn-svelte.',
		icon: '📚',
		tags: ['welcome', 'guide'],
		isPinned: true,
		content: `# Welcome to Your Local Wiki KB

Start with your [Daily brief](/_work). Ask “What changed recently?” to see the latest work, or search for “Embedded SurrealDB Storage” and open a cited page.

## Plan your day

- Choose **New task** to set an owner, priority and due date. Switch to **Assigned to me** to see your own queue.
- Open **Daily note** to capture team decisions. The workspace shares one note per day.
- Choose **Follow up** beside a source to connect a task to a page or note.
- Save a question to run it again against the latest workspace records. Your saved questions are private to your account.
- Connect an agent from [MCP & Tokens](/_tokens) to read the brief or propose edits with your chosen permissions.

## Key Capabilities

- **Path-Routed Pages** — Organize docs naturally with URLs like \`/guides/getting-started\` or \`/architecture/surrealdb\`.
- **Embedded Local SurrealDB** — Zero external database server required. All pages, versions, tags, and graph edges persist locally via SurrealKV.
- **Knowledge Graph & Backlinks** — Use \`[[guides/getting-started]]\` or standard Markdown links like \`[Architecture](/architecture/overview)\` to automatically connect pages in SurrealDB's graph engine.
- **Full Version History** — Every edit records an immutable snapshot with line-by-line diffs and one-click restore.
- **Instant Command Palette** — Press \`Ctrl+K\` (or \`Cmd+K\`) anywhere to jump to pages or trigger actions.

## Explore Starter Pages

1. [[guides/getting-started|Getting Started Guide]] — Learn how to organize paths, tags, and links.
2. [[guides/markdown-reference|Markdown & WikiLinks Reference]] — Formatting syntax, tables, and code blocks.
3. [[architecture/overview|System Architecture]] — How SvelteKit Remote Functions, Async Components, and SurrealDB fit together.
4. [[architecture/surrealdb|Embedded SurrealDB Storage]] — Local persistence, schema, and graph relations.

> Tip: Click **Edit** in the top bar to modify this page, or click **New Page** in the sidebar to start documenting your own notes.
`
	},
	{
		path: 'guides/getting-started',
		title: 'Getting Started Guide',
		description: 'How to structure pages, folders, tags, and internal links in your local wiki.',
		icon: '🚀',
		tags: ['guide', 'workflow'],
		isPinned: false,
		content: `# Getting Started Guide

Your wiki organizes knowledge using clean hierarchical URL paths — just like Wiki.js.

## Creating Hierarchical Paths

Every slash \`/\` in a page path automatically creates a virtual folder in the left sidebar:

- \`guides/getting-started\` → appears under **Guides**
- \`engineering/runbooks/deploy\` → appears under **Engineering → Runbooks**
- \`notes/2026/q4-review\` → appears under **Notes → 2026**

Reserved routes begin with an underscore (\`/_search\`, \`/_tags\`, \`/_graph\`, \`/_assets\`, \`/_settings\`), so your content paths never collide with application routes.

## Linking Pages Together

Connect related pages using either syntax:

- WikiLink syntax: \`[[architecture/overview]]\` or \`[[architecture/overview|Custom Label]]\`
- Standard root-relative Markdown link: \`[Markdown Reference](/guides/markdown-reference)\`

Saving a page automatically updates SurrealDB \`links_to\` graph edges. Visit the [Knowledge Graph](/_graph) to visualize connections and spot broken links or orphan pages.

## Back to Home

Return to [[home|Home]] anytime.
`
	},
	{
		path: 'guides/markdown-reference',
		title: 'Markdown & WikiLinks Reference',
		description: 'Supported GitHub-Flavored Markdown features, headings, code blocks, and tables.',
		icon: '✍️',
		tags: ['guide', 'markdown'],
		isPinned: false,
		content: `# Markdown & WikiLinks Reference

All pages are written in **GitHub-Flavored Markdown (GFM)** and sanitized server-side before rendering.

## Headings & Table of Contents

Headings (\`##\`, \`###\`, \`####\`) automatically populate the **On This Page** table of contents on the right side of the reader view.

## Code Blocks

\`\`\`ts
// Clean, single-responsibility remote query
export const getPageByPath = query(pagePathSchema, async (path) => {
  return pageService.getPageDetailByPath(path);
});
\`\`\`

## Tables

| Feature | Route | Storage |
| --- | --- | --- |
| Wiki Pages | \`/<any/path>\` | SurrealDB \`page\` table |
| Version History | \`/_history/<path>\` | SurrealDB \`page_version\` table |
| Knowledge Graph | \`/_graph\` | SurrealDB \`links_to\` edges |
| Local Assets | \`/_assets\` | Local disk + SurrealDB \`asset\` |

## Blockquotes & Lists

> Good documentation is small, linked, and easy to evolve.

- [x] Path-routed pages
- [x] Version diffs & restore
- [x] Graph backlinks & broken link detection

See also: [[guides/getting-started]] and [[architecture/overview]].
`
	},
	{
		path: 'architecture/overview',
		title: 'System Architecture',
		description: 'Layered fullstack design separating domain logic, services, repositories, and UI.',
		icon: '🏛️',
		tags: ['architecture', 'sveltekit'],
		isPinned: false,
		content: `# System Architecture

This application strictly separates concerns across four clean layers so business logic never mixes with UI or database drivers.

## Layered Boundaries

1. **Domain Layer (\`src/lib/domain/\`)** — Pure TypeScript types, Zod validation schemas, path normalization, tree builder, link parser, and line diff algorithm. Zero I/O and zero server imports.
2. **Database & Repository Layer (\`src/lib/server/db/\`, \`src/lib/server/repositories/\`)** — Embedded SurrealDB client, SCHEMAFULL schema definitions, and atomic single-query repository functions.
3. **Service & Security Layer (\`src/lib/server/services/\`, \`src/lib/server/security/\`)** — Business workflows, markdown rendering + HTML sanitization, session signing, and backup export/import.
4. **Remote Functions & UI (\`src/lib/remote/\`, \`src/lib/components/\`, \`src/routes/\`)** — SvelteKit Remote Functions (\`query\`, \`form\`, \`command\`) consumed with Svelte 5 async \`await\` expressions and modular shadcn-svelte components.

## Security Guarantees

- All secrets and DB configuration live strictly in \`src/lib/server/config/env.ts\` via \`$env/dynamic/private\`.
- No internal secret, hash, or server-only module is ever exposed to client bundles.
- Rendered HTML passes through a strict allowlist sanitizer on the server.

Related: [[architecture/surrealdb|Embedded SurrealDB Storage]] and [[home|Home]].
`
	},
	{
		path: 'architecture/surrealdb',
		title: 'Embedded SurrealDB Storage',
		description: 'How SurrealKV persists documents, versions, and graph relations locally.',
		icon: '🗄️',
		tags: ['architecture', 'surrealdb', 'database'],
		isPinned: false,
		content: `# Embedded SurrealDB Storage

SurrealDB runs **embedded directly inside the Node.js server process** via \`@surrealdb/node\` and \`surrealkv://\`.

## Why Embedded SurrealDB?

- **Zero Setup** — No Docker containers or external PostgreSQL service to maintain locally.
- **Multi-Model Native** — Stores structured documents (\`page\`, \`page_version\`, \`asset\`, \`workspace_settings\`) alongside native graph edges (\`RELATE $from->links_to->$to\`) in one engine.
- **Fast Automated Tests** — Unit and integration tests run against \`mem://\` in milliseconds with full schema parity.

## Backup & Portability

Visit [Settings](/_settings) anytime to export your entire Knowledge Base (pages, versions, and workspace settings) to a clean JSON backup file, or inspect the [Knowledge Graph](/_graph).

See also: [[architecture/overview]] and [[home]].
`
	}
];
