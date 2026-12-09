# Lolobase

> **A local-first, fullstack personal & team Wiki Knowledge Base built with SvelteKit, embedded SurrealDB (SurrealKV), shadcn-svelte, Hybrid BM25 + Fuzzy Search, RBAC, and a built-in Streamable HTTP MCP server for AI agents.**

![SvelteKit](https://img.shields.io/badge/SvelteKit-3-ff3e00?logo=svelte&logoColor=white)
![Svelte](https://img.shields.io/badge/Svelte-5_Async_%2B_Remote_Functions-ff3e00?logo=svelte&logoColor=white)
![SurrealDB](https://img.shields.io/badge/SurrealDB-Embedded_SurrealKV-ff00a0)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4_%2B_shadcn--svelte-06b6d4?logo=tailwindcss&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-2025--03--26_Streamable_HTTP-10b981)
![License](https://img.shields.io/badge/License-MIT-blue)

**Lolobase** reimagines Wiki.js as a fast, zero-external-database, local-first knowledge base designed for both humans and AI coding assistants. Everything runs in a single Node.js process backed by embedded **SurrealDB (`@surrealdb/node` + SurrealKV)** — no PostgreSQL, Redis, or ElasticSearch required.

---

## Key Features

### Knowledge Authoring & Organization
- **Multi-Workspace Isolation** (`/_workspaces`, `/w/<workspace>/<path>`) — Run completely isolated knowledge bases (pages, folders, notes, Kanban boards, graph edges, drawings, comments, approvals, assets, and settings) inside one embedded SurrealDB instance.
- **Lightweight Notes & Daily Scratchpad** (`/_notes`) — Quick Capture, Today's Daily Note, color accents, pinning/archiving, interactive Markdown checklists, one-click promotion to formal Wiki pages, and task extraction to Kanban.
- **Multi-Board Task Tracking Kanban** (`/_kanban`) — Customizable workflow columns with WIP limits, drag-and-drop & menu move controls, Board/List views, subtasks, due dates, assignees, Wiki/Note cross-links, and ```` ```kanban ```` Markdown embeds.
- **Path-Routed Pages & Explicit Folder Hierarchy** (`/` and `/<any/nested/path>`) — Create nested folders directly in the sidebar, browse breadcrumbs and auto-generated Table of Contents, and keep reserved system routes cleanly separated under `/_`.
- **Obsidian-Style Interactive Knowledge Graph** (`/_graph`) — Real-time force-directed physics canvas with node dragging, pan/zoom, live filtering, orphan toggle, physics tuning, and broken-link detection powered by SurrealDB `links_to` graph edges (`[[path/to/page]]`).
- **Dual-Engine Hybrid Search** (`/_search` & `Ctrl+K`) — Combines **SurrealDB native Full-Text BM25** (`DEFINE ANALYZER` + `FULLTEXT BM25`) with a pure-domain **Hybrid Fuzzy Engine** supporting Damerau-Levenshtein typo tolerance (`surealkv` → `SurrealKV`), Obsidian-style subsequence acronyms (`kg` → `Knowledge Graph`), CJK 2-gram matching, and XSS-safe `<mark>` highlights.

### Diagrams, Math & Visual Canvas
- **Mermaid, KaTeX, PlantUML & Kroki** — Render flowcharts/sequence diagrams (` ```mermaid `), inline & display LaTeX math (`$...$`, `$$...$$`, ` ```katex `), PlantUML (` ```plantuml `), and Kroki diagrams (` ```graphviz `, ` ```d2 `, ` ```erd `, ` ```kroki:<type> `) through a sanitized server-only proxy.
- **Interactive Drawing Studio & Excalidraw Embed** (`/_draw`) — Draw vector diagrams directly in-app, import/export `.excalidraw` v2 JSON and SVG files, and embed drawings in any page via ` ```excalidraw `.

### Collaboration, Auth & Access Control
- **Native SurrealDB Authentication** (`/_auth`) — Built on SurrealDB `DEFINE ACCESS ... TYPE RECORD` with Argon2 password hashing, HttpOnly JWT sessions, and automatic redirect to Sign Up (`/_auth?mode=signup`) for unauthenticated visitors.
- **Full RBAC & Path-Scoped Rules** (`/_rbac`) — Built-in (`admin`, `editor`, `reviewer`, `viewer`) and custom roles, granular permissions, and `allow`/`deny` path rules (`exact`, `prefix`, `subtree`) enforced uniformly across UI, remote functions, search, graph, and MCP.
- **Comments, Inline Annotations & Pending Approvals** (`/_approvals`) — Highlight any passage to attach quoted annotations, reply in threads, submit proposed edits for review, inspect line-by-line diffs, and approve or reject changes.
- **Version History, Tags, Local Assets & JSON Backups** (`/_history/<path>`, `/_tags`, `/_assets`, `/_settings`).

### Native MCP Server for AI Agents (`/_mcp` & `/_tokens`)
- **Streamable HTTP JSON-RPC 2.0 MCP Server** (`2025-03-26`) — Supports `initialize` (with built-in server `instructions`), `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, and `prompts/get`.
- **Expiring, Scoped Personal Access Tokens (`wkb_...`)** — Mint tokens with configurable expiration (`1h`, `24h`, `7d`, `30d`, `90d`, `1y`, or custom date/time), workspace scoping, and granular permissions (`mcp:read`, `mcp:write`, `pages:read`, `pages:write`, `comments:read`, `comments:write`, `approvals:submit`). Plaintext is shown once; only SHA-256 hashes are persisted.
- **Agent Skills & Ready-to-Copy Client Configs** — Copy prefilled snippets for **Claude Code**, **Cursor**, **VS Code**, and **cURL**, or download the built-in **`SKILL.md`** directly from `/_tokens`.

---

## Architecture

Lolobase enforces strict layer separation and zero client-side secret exposure:

```text
src/
├── env.ts                     # Typed private server-only env declarations ($app/env/private)
├── hooks.server.ts            # Session verification, RBAC resolution & /_mcp Bearer allowlist
├── lib/
│   ├── domain/                # Pure TypeScript models, Zod schemas, RBAC policy, fuzzy search, MCP guide
│   ├── server/
│   │   ├── db/                # Embedded SurrealDB client, SCHEMAFULL schema, bootstrap & seed
│   │   ├── repositories/      # Focused SurrealQL data-access modules (one per domain entity)
│   │   ├── services/          # Business logic (pages, search, graph, auth, RBAC, MCP tokens, approvals)
│   │   ├── security/          # Auth guards, path guards, HTML/SVG sanitizer, HMAC session cookies
│   │   └── mcp/               # Streamable HTTP JSON-RPC 2.0 protocol, tool registry & RBAC gate
│   ├── remote/                # Thin SvelteKit Remote Functions (*.remote.ts)
│   └── components/            # Modular shadcn-svelte & domain UI components
├── routes/                    # Path-routed wiki views, /_ system & admin views, /_mcp & /_api endpoints
scripts/                       # Production runner (start.mjs) & zero-downtime Proxmox deploy pipeline
infra/terraform/               # Declarative Proxmox LXC IaC (bpg/proxmox)
```

---

## Quick Start

### Prerequisites
- **Node.js 22+**
- **pnpm 10+**

### Local Development

```bash
git clone https://github.com/mantou-fw/Lolobase.git
cd Lolobase
pnpm install
cp .env.example .env   # optional — sensible local defaults work out of the box
pnpm dev
```

Open **http://127.0.0.1:5173** and create your first local account (automatically granted the **Administrator** role on a brand-new database).

### Scripts

```bash
pnpm dev             # Start local dev server with embedded SurrealKV
pnpm test            # Run Vitest unit, security & embedded SurrealDB integration tests
pnpm check           # Run svelte-kit sync + svelte-check type checking
pnpm build           # Build production Node.js bundle (@sveltejs/adapter-node)
pnpm start           # Run production server locally (scripts/start.mjs)
pnpm deploy:proxmox  # Run CI gate, build locally, and zero-downtime deploy to Proxmox LXC
pnpm desktop:test    # Run Go unit tests for the MyGo desktop wrapper
pnpm desktop:build   # Build SvelteKit + package standalone MyGo desktop app (desktop/dist/)
pnpm desktop:installer # Package MyGo desktop app + Windows NSIS setup installer
pnpm infra:plan      # Preview Terraform Proxmox LXC changes
pnpm infra:apply     # Apply Terraform Proxmox LXC changes
```

---

## Environment Variables

All secrets are strictly **server-only** (`src/env.ts` → `$app/env/private`) and never bundled into `build/client`. See [`.env.example`](.env.example):

| Variable | Default | Description |
| --- | --- | --- |
| `WIKI_DB_URL` | `surrealkv://./data/wiki.surrealkv` | Embedded SurrealDB connection URL (`surrealkv://` or `mem://`) |
| `WIKI_DB_NAMESPACE` | `wiki` | SurrealDB namespace |
| `WIKI_DB_DATABASE` | `kb` | SurrealDB database name |
| `WIKI_ASSETS_DIR` | `./data/assets` | Local directory for uploaded files & images |
| `WIKI_SESSION_SECRET` | *(auto-generated if empty)* | HMAC secret for signing session cookies |
| `WIKI_ADMIN_PASSPHRASE` | *(empty / disabled)* | Optional additional edit-lock passphrase |
| `WIKI_KROKI_URL` | `https://kroki.io` | Server-only Kroki / PlantUML rendering endpoint |
| `HOST` / `PORT` / `ORIGIN` | `127.0.0.1` / `3000` / `http://$HOST:$PORT` | Production Node server bind & SvelteKit origin |

---

## Connecting AI Agents via MCP

1. Sign in to Lolobase, click your **Avatar** in the top-right header, and open **Admin Settings → MCP & Tokens** (`/_tokens`).
2. Click **New MCP Token**, select a workspace, scopes, and expiration time, then copy your one-time `wkb_...` token.
3. Paste the prefilled snippet into your agent client:

```bash
# Claude Code example
claude mcp add --transport http lolobase http://127.0.0.1:5173/_mcp \
  --header "Authorization: Bearer wkb_YOUR_TOKEN_HERE"
```

Connected agents automatically receive server `instructions`, built-in MCP Prompts (`write_wiki_page`, `link_knowledge_graph`, `propose_page_update`), the `get_agent_guide` tool, and you can also download **`SKILL.md`** directly from `/_tokens`.

---

## Desktop App (MyGo)

Lolobase ships with a pure-Go, zero-CGO desktop wrapper powered by [MyGo](https://mygo.run/zh/docs) in [`desktop/`](desktop/README.md), using each OS's built-in WebView (`WebView2` / `WKWebView` / `WebKitGTK`):

- **Local Standalone Mode (default)**: Silently starts the local SvelteKit + embedded SurrealKV server on a free port with persistent data under `%AppData%\Lolobase\data` (Windows) or `~/Library/Application Support/Lolobase/data` (macOS).
- **Remote Server Mode**: Launch directly against your Proxmox server via `--url http://192.168.0.145:3000`, `LOLOBASE_URL`, or `%AppData%\Lolobase\desktop.json`.

```bash
pnpm desktop:build       # Produces desktop/dist/windows-amd64/Lolobase.exe
pnpm desktop:installer   # Also builds the Windows NSIS installer
```

---

## Self-Hosting on Proxmox (Terraform + Zero-Downtime Deploy)

Declarative Proxmox LXC infrastructure (using `bpg/proxmox`) and a fast zero-downtime deployment script are included:

1. See [`infra/terraform/README.md`](infra/terraform/README.md) to configure your gitignored `infra/terraform/terraform.tfvars` and provision or import an LXC container (`2 CPU · 2GB RAM · 32GB Storage`).
2. Create a gitignored `.deploy.local.json` in the repo root (or set `PROXMOX_HOST` / `PROXMOX_CT_ID`):
   ```json
   {
     "proxmoxHost": "root@192.168.1.100",
     "ctId": 132,
     "port": 3000
   }
   ```
3. Run `pnpm deploy:proxmox` — runs `pnpm test` + `pnpm check` → builds locally → uploads artifact to staging → atomically swaps `build/` (preserving `/var/lib/wiki-kb` and `/etc/wiki-kb/env`) → gracefully restarts `wiki-kb.service` → verifies live HTTP & MCP health.

---

## Security Highlights

- Zero secrets exposed to client JS bundles (audited in CI/build).
- Passwords hashed natively with SurrealDB Argon2 (`crypto::argon2::generate`).
- MCP tokens stored as SHA-256 hashes only, verified with `crypto.timingSafeEqual`, and strictly isolated from browser session cookies.
- Rendered Markdown & diagram SVGs sanitized server-side (`sanitize-html`), and search highlights rendered safely without `{@html}`.
- `.gitignore` excludes all local databases (`/data`, `*.surrealkv`), `.env` files, SSH keys, `.deploy.local.json`, `*.tfvars`, and `*.tfstate*`.

---

## License

[MIT](LICENSE)
