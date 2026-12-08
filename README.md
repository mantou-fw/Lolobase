# Local Wiki KB (SvelteKit + Embedded SurrealDB + shadcn-svelte)

A clean, local-first redesign of Wiki.js built with **SvelteKit Fullstack**, **embedded local SurrealDB (`@surrealdb/node` + SurrealKV)**, **Svelte 5 async components & SvelteKit Remote Functions**, and **shadcn-svelte** (Tailwind CSS v4).

## Features

- **Multiple Workspaces** (`/_workspaces` & `/w/<workspace>/<path>`) — Isolated local knowledge bases (pages, folders, versions, tags, graph edges, drawings, comments, approvals, assets, and settings) inside one embedded SurrealDB instance.
- **Explicit Folder Hierarchy & Path-Routed Pages** (`/` and `/<any/hierarchical/path>`) — Create top-level or nested folders directly in the sidebar tree, plus breadcrumbs, Table of Contents, and reserved `/_` system routes.
- **Obsidian-Style Interactive Knowledge Graph** (`/_graph`) — Real-time force-directed physics layout with node dragging, pan/zoom, live filtering, orphan toggle, physics sliders, and broken-link detection powered by SurrealDB `links_to` graph edges.
- **Native SurrealDB Authentication & Full RBAC** (`/_auth` & `/_rbac`) — Built on SurrealDB `DEFINE ACCESS ... TYPE RECORD` with Argon2 password hashing, HttpOnly JWT sessions, automatic redirect to Sign Up (`/_auth?mode=signup`) for unauthenticated visitors, system & custom roles (`admin`, `editor`, `reviewer`, `viewer`), granular permissions, and path-scoped `allow`/`deny` page rules.
- **Diagrams & Math Rendering** — Native support for **Mermaid**, **KaTeX** (`$...$`, `$$...$$`, ```` ```katex ````), **PlantUML** (```` ```plantuml ````), and **Kroki** (```` ```graphviz ````, ```` ```d2 ````, ```` ```erd ````, ```` ```kroki:<type> ````) via a sanitized server-only proxy.
- **Interactive Drawing Canvas & Excalidraw Embed** (`/_draw`) — Draw vector diagrams directly in the app, import/export official `.excalidraw` v2 JSON & SVG files, and embed drawings into any page with ```` ```excalidraw ````.
- **Comments & Inline Text Annotations** — Highlight any passage in a wiki article to attach a quoted annotation, post threaded replies, and resolve/reopen threads.
- **Edits & Pending Approval Queue** (`/_approvals`) — Submit proposed edits for review, inspect line-by-line diffs, and approve/publish or reject with review notes.
- **MCP Server & Expiring Personal Access Tokens** (`/_mcp` & `/_tokens`) — Streamable HTTP JSON-RPC 2.0 MCP server modeled on Wiki.js (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`) with SHA-256 hashed `wkb_...` tokens, configurable expiration (`1h`, `24h`, `7d`, `30d`, `90d`, `1y`, or custom date/time), workspace & scope restrictions, live RBAC path enforcement, and ready-to-copy Claude Code / Cursor / VS Code / cURL snippets.
- **Version History, Search, Tags, Local Assets & JSON Backups** (`/_history/<path>`, `/_search`, `Ctrl+K`, `/_tags`, `/_assets`, `/_settings`).

## Getting Started

```bash
pnpm install
pnpm dev
```

### Scripts

```bash
pnpm dev        # Start local dev server with embedded SurrealDB
pnpm check      # Run svelte-kit sync + svelte-check type checking
pnpm test       # Run Vitest domain, security, and SurrealDB integration tests
pnpm build      # Build production Node bundle (adapter-node)
pnpm start      # Run production server locally with HTTP origin configured
```
