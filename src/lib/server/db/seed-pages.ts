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
		description: 'A fast, local-first knowledge base powered by SvelteKit, PostgreSQL, and shadcn-svelte.',
		icon: '📚',
		tags: ['welcome', 'guide'],
		isPinned: true,
		content: `# Welcome to Your Local Wiki KB

This is your **local-first Knowledge Base**, redesigned from Wiki.js on top of **SvelteKit Fullstack**, **PostgreSQL + pgvector**, and **shadcn-svelte**.

## Key Capabilities

- **Path-Routed Pages** — Organize docs naturally with URLs like \`/guides/getting-started\` or \`/architecture/postgresql\`.
- **PostgreSQL Storage** — Pages, versions, tags, graph links, notes, tasks, and analytics persist in PostgreSQL via Drizzle ORM.
- **Knowledge Graph & Backlinks** — Use \`[[guides/getting-started]]\` or standard Markdown links like \`[Architecture](/architecture/overview)\` to automatically connect pages through indexed link relations.
- **Full Version History** — Every edit records an immutable snapshot with line-by-line diffs and one-click restore.
- **Instant Command Palette** — Press \`Ctrl+K\` (or \`Cmd+K\`) anywhere to jump to pages or trigger actions.

## Explore Starter Pages

1. [[guides/getting-started|Getting Started Guide]] — Learn how to organize paths, tags, and links.
2. [[guides/markdown-reference|Markdown & WikiLinks Reference]] — Formatting syntax, tables, and code blocks.
3. [[architecture/overview|System Architecture]] — How SvelteKit Remote Functions, Async Components, and PostgreSQL fit together.
4. [[architecture/postgresql|PostgreSQL Storage & Search]] — Local persistence, schema migrations, and full-text search.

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

Saving a page automatically updates PostgreSQL page link records. Visit the [Knowledge Graph](/_graph) to visualize connections and spot broken links or orphan pages.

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
| Wiki Pages | \`/<any/path>\` | PostgreSQL \`pages\` table |
| Version History | \`/_history/<path>\` | PostgreSQL \`page_versions\` table |
| Knowledge Graph | \`/_graph\` | PostgreSQL \`page_links\` relation |
| Local Assets | \`/_assets\` | Local disk + PostgreSQL \`assets\` |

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
2. **Database & Repository Layer (\`src/lib/server/db/\`, \`src/lib/server/repositories/\`)** — PostgreSQL connection pooling with Drizzle ORM, SQL migrations, and workspace-scoped repository functions.
3. **Service & Security Layer (\`src/lib/server/services/\`, \`src/lib/server/security/\`)** — Business workflows, markdown rendering + HTML sanitization, session signing, search analytics, and backup export.
4. **Remote Functions & UI (\`src/lib/remote/\`, \`src/lib/components/\`, \`src/routes/\`)** — SvelteKit Remote Functions (\`query\`, \`form\`, \`command\`) consumed with Svelte 5 async \`await\` expressions and modular shadcn-svelte components.

## Security Guarantees

- All secrets and DB configuration live strictly in \`src/lib/server/config/env.ts\` via \`$app/env/private\`.
- No internal secret, hash, or server-only module is ever exposed to client bundles.
- Rendered HTML passes through a strict allowlist sanitizer on the server.

Related: [[architecture/postgresql|PostgreSQL Storage & Search]] and [[home|Home]].
`
	},
	{
		path: 'architecture/postgresql',
		title: 'PostgreSQL Storage & Search',
		description: 'How PostgreSQL, Drizzle ORM, pg_trgm, and pgvector persist documents, versions, graph links, and search.',
		icon: '🐘',
		tags: ['architecture', 'postgresql', 'database'],
		isPinned: false,
		content: `# PostgreSQL Storage & Search

Lolobase uses **PostgreSQL** through **Drizzle ORM** with workspace-scoped relational tables and JSONB for flexible document fields.

## Core Tables

- **Pages & versions** — \`pages\` stores path slugs, status, visibility, frontmatter, and a generated \`tsvector\` search vector; \`page_versions\` keeps immutable snapshots.
- **Graph links** — \`page_links\` uses foreign keys for resolved targets and keeps broken targets queryable by slug.
- **Collaboration** — comments, approvals, notes, Kanban boards/columns/tasks, and assets are all scoped by \`workspace_id\`.
- **Search & AI** — \`search_analytics\`, \`mcp_tokens\`, and optional pgvector \`doc_chunks\` support hybrid search and MCP agents.

## Migrations & Tests

Run \`bootstrapDb()\` (or the app's first repository call) to create required extensions (\`pgcrypto\`, \`pg_trgm\`, \`vector\`) and apply Drizzle migrations from \`drizzle/\`. Tests use a dedicated \`lolobase_test\` database via \`DATABASE_URL\`.

## Backup & Portability

Visit [Settings](/_settings) anytime to export your Knowledge Base as JSON, or use standard PostgreSQL tools such as \`pg_dump\` for full database backups.

See also: [[architecture/overview]] and [[home]].
`
	}
];
