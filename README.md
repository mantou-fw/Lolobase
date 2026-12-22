# Lolobase

> **A local-first, fullstack personal & team Wiki Knowledge Base built with SvelteKit, PostgreSQL (Drizzle ORM + pg_trgm + pgvector), shadcn-svelte, hybrid full-text/trigram/fuzzy search, RBAC, and a built-in Streamable HTTP MCP server for AI agents.**

![SvelteKit](https://img.shields.io/badge/SvelteKit-3-ff3e00?logo=svelte&logoColor=white)
![Svelte](https://img.shields.io/badge/Svelte-5_Async_%2B_Remote_Functions-ff3e00?logo=svelte&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17_%2B_pgvector-4169e1?logo=postgresql&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4_%2B_shadcn--svelte-06b6d4?logo=tailwindcss&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-2025--03--26_Streamable_HTTP-10b981)
![License](https://img.shields.io/badge/License-MIT-blue)

**Lolobase** reimagines Wiki.js as a fast local-first knowledge base designed for both humans and AI coding assistants. The application runs as one Node.js process backed by **PostgreSQL** through **Drizzle ORM**, with workspace-scoped relational tables, JSONB document fields, PostgreSQL full-text/trigram search, and optional pgvector embeddings.

---

## Key Features

### Knowledge Authoring & Organization
- **Multi-Workspace Isolation** (`/_workspaces`, `/w/<workspace>/<path>`) — Isolated pages, folders, graph links, drawings, comments, approvals, assets, notes, Kanban boards, and settings scoped by `workspace_id`.
- **Path-Routed Pages & Explicit Folder Hierarchy** (`/` and `/<any/nested/path>`) — Nested folders in the sidebar, breadcrumbs, auto-generated Table of Contents, and reserved system routes under `/_`.
- **Interactive Knowledge Graph** (`/_graph`) — Force-directed graph canvas with orphan/broken-link detection backed by PostgreSQL `page_links` rows (`[[path/to/page]]`).
- **Hybrid Search** (`/_search` & `Ctrl+K`) — PostgreSQL `ts_rank` full-text search over generated `search_vector`, `pg_trgm` similarity/ILIKE ranking, and a pure-domain Damerau-Levenshtein/fuzzy engine for typos, subsequence acronyms, CJK matching, and safe highlights. Searches are recorded in `search_analytics`.

### Diagrams, Math & Visual Canvas
- **Mermaid, KaTeX, PlantUML & Kroki** — Render diagrams and math through a sanitized server-only proxy (`$...$`, ` $$...$$ `, ` ```mermaid `, ` ```plantuml `, ` ```graphviz `, ` ```d2 `, ` ```kroki:<type> `).
- **Interactive Drawing Studio & Excalidraw Embed** (`/_draw`) — Draw vector diagrams in-app, import/export `.excalidraw` v2 JSON and SVG, and embed drawings in pages via ` ```excalidraw `. Scenes are stored as JSONB in `drawings.canvas_data`.

### Collaboration, Auth & Access Control
- **Local Account Authentication** (`/_auth`) — Scrypt password hashing with per-user salts, opaque HttpOnly session cookies backed by SHA-256 token hashes in PostgreSQL, and automatic first-user admin assignment.
- **Full RBAC & Path-Scoped Rules** (`/_rbac`) — Built-in (`admin`, `editor`, `reviewer`, `viewer`) and custom roles, granular permissions, and `allow`/`deny` path rules (`exact`, `prefix`, `subtree`) enforced across UI, remote functions, search, graph, and MCP.
- **Comments, Inline Annotations & Pending Approvals** (`/_reviews`) — Quoted annotations, threaded replies, edit proposals, diffs, and approve/reject workflows.
- **Version History, Tags, Local Assets & JSON Backups** (`/_history/<path>`, `/_tags`, `/_assets`, `/_settings`).
- **Kanban Boards & Tasks** (`/_kanban`) — Keyed columns, fractional-rank task ordering with transactional moves/rebalance, checklists, due dates, and note extraction.

### Native MCP Server for AI Agents (`/_mcp` & `/_tokens`)
- **Streamable HTTP JSON-RPC 2.0 MCP Server** (`2025-03-26`) — Supports `initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, and `prompts/get`.
- **Expiring, Scoped Personal Access Tokens (`wkb_...`)** — Configurable expiration, workspace scoping, and granular scopes. Plaintext is shown once; only SHA-256 hashes are persisted in `mcp_tokens`.

---

## Architecture

```text
src/
├── env.ts                     # Typed private server-only env declarations ($app/env/private)
├── hooks.server.ts            # Session verification, RBAC resolution & /_mcp Bearer allowlist
├── lib/
│   ├── domain/                # Pure TypeScript models, Zod schemas, RBAC policy, fuzzy search, MCP guide
│   ├── server/
│   │   ├── db/                # pg Pool + Drizzle client, schema.ts, bootstrap.ts, seed-data.ts
│   │   ├── repositories/      # Workspace-scoped Drizzle data access modules
│   │   ├── services/          # Business logic (pages, search, graph, auth, RBAC, MCP tokens, approvals…)
│   │   ├── security/          # Auth guards, path guards, HTML/SVG sanitizer, session cookies
│   │   └── mcp/               # Streamable HTTP JSON-RPC protocol, tool registry & RBAC gate
│   ├── remote/                # Thin SvelteKit Remote Functions (*.remote.ts)
│   └── components/            # Modular shadcn-svelte & domain UI components
├── routes/                    # Wiki views, /_ system views, /_mcp & /_api endpoints
drizzle/                       # Drizzle SQL migrations (0000 → 0002) and snapshots
scripts/
├── start.mjs                  # Production runner
├── migrate-surreal-to-pg.ts   # Rerunnable JSON backup migration → PostgreSQL
├── deploy-proxmox.ps1         # Zero-downtime Proxmox deploy orchestrator
├── remote-install.sh          # Remote install/update, PostgreSQL setup & backup cron
└── provision-postgres.sh      # Shared PostgreSQL + pgvector + DB/role/extension provisioning
infra/terraform/               # Declarative Proxmox LXC IaC + PostgreSQL provisioning
docs/smoke-test.md             # Manual/automated smoke-test checklist
```

---

## Quick Start

### Prerequisites
- **Node.js 22+**
- **pnpm 10+**
- **PostgreSQL 15+** (tested with PostgreSQL 17) with extensions `pgcrypto`, `pg_trgm`, and `vector` (pgvector; **0.5.0+** is required for the HNSW index, tested with 1.0.0).

### Database Setup

Create a database and role, then enable the extensions as a PostgreSQL superuser:

```sql
CREATE ROLE lolobase LOGIN PASSWORD 'change-me';
CREATE DATABASE lolobase OWNER lolobase;
\c lolobase
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;
```

Copy `.env.example` to `.env` (gitignored) and set `DATABASE_URL`:

```dotenv
DATABASE_URL=postgres://lolobase:change-me@127.0.0.1:5432/lolobase
PG_POOL_MAX=10
PG_SSL_MODE=disable
PGVECTOR_ENABLED=true
```

### Local Development

```bash
git clone https://github.com/mantou-fw/Lolobase.git
cd Lolobase
pnpm install
cp .env.example .env   # edit DATABASE_URL and secrets for your local PostgreSQL
pnpm dev
```

Open **http://127.0.0.1:5173** and create your first account (automatically granted the **Administrator** role on a brand-new database). The first repository call runs `bootstrapDb()`: it checks connectivity, ensures `pgcrypto`/`pg_trgm`/`vector` extensions exist, applies Drizzle migrations from `drizzle/`, and idempotently seeds the default workspace/system roles/starter pages.

### Scripts

```bash
pnpm dev             # Start local dev server
pnpm test            # Run full Vitest suite (requires lolobase_test in .env/DATABASE_URL)
pnpm check           # svelte-kit sync + svelte-check type checking
pnpm exec drizzle-kit check  # Validate migration snapshots
pnpm build           # Build production Node.js bundle (@sveltejs/adapter-node)
pnpm start           # Run production server locally (scripts/start.mjs)
pnpm deploy:proxmox  # CI gate, build locally, and zero-downtime deploy to Proxmox LXC
pnpm infra:plan      # Preview Terraform Proxmox LXC changes
pnpm infra:apply     # Apply Terraform Proxmox LXC changes
```

### Testing

PostgreSQL-backed tests use the database in `DATABASE_URL` and reset **only** databases whose name contains `test` (for example `lolobase_test`). Never point test runs at `lolobase_dev` or production.

```bash
# .env (gitignored): DATABASE_URL=postgres://lolobase:...@127.0.0.1:5432/lolobase_test
pnpm test
```

The suite covers domain logic, security, repository CRUD/workspace isolation, transactions/rebalance, search ranking/analytics, MCP tokens, and the SurrealDB JSON migration script. See [`docs/smoke-test.md`](docs/smoke-test.md) for the manual/automated smoke checklist.

---

## Environment Variables

All secrets are strictly **server-only** (`src/env.ts` → `$app/env/private`) and never bundled into `build/client`. See [`.env.example`](.env.example):

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://lolobase:lolobase@localhost:5432/lolobase` | PostgreSQL connection string used by `pg` + Drizzle |
| `PG_POOL_MAX` | `10` | Maximum connections in the `pg` pool |
| `PG_SSL_MODE` | `disable` | PostgreSQL TLS mode: `disable`, `prefer`, `require`, `verify-full` |
| `PGVECTOR_ENABLED` | `true` | Enable pgvector embeddings/vector indexes (requires `vector` extension) |
| `WIKI_ASSETS_DIR` | `./data/assets` | Local directory for uploaded files & images |
| `WIKI_SESSION_SECRET` | *(auto-generated if empty)* | HMAC secret for passphrase session cookies |
| `WIKI_ADMIN_PASSPHRASE` | *(empty / disabled)* | Optional additional edit-lock passphrase |
| `WIKI_KROKI_URL` | `https://kroki.io` | Server-only Kroki / PlantUML rendering endpoint |
| `HOST` / `PORT` / `ORIGIN` | `127.0.0.1` / `3000` / `http://$HOST:$PORT` | Production Node server bind & SvelteKit origin |

---

## Migrating a SurrealDB Backup

The migration utility accepts legacy SurrealDB export/backup JSON and writes into PostgreSQL in foreign-key order using deterministic RFC-4122 v4-shaped legacy-id → UUID mapping so it can be rerun safely. Preview is transactional and rolls back (no database writes):

```bash
node --experimental-strip-types scripts/migrate-surreal-to-pg.ts \
  --input backup.json \
  --dry-run
```

Apply to a test database (`test` in the database name) after reviewing the report:

```bash
DATABASE_URL=postgres://lolobase:...@127.0.0.1:5432/lolobase_test \
node --experimental-strip-types scripts/migrate-surreal-to-pg.ts \
  --input backup.json \
  --report migration-report.json \
  --yes
```

Non-test databases are refused unless both `--allow-non-test-db` and `--yes` are supplied, and `.env` is only auto-read for test databases (pass `--database-url` explicitly for non-test targets). The report is written before `COMMIT` so a report write failure rolls back all migration writes. It contains per-workspace imported counts (excluding seed rows), per-table totals, source-vs-target SHA-256 checksums for every imported page, mapped-id count, separate `brokenLinks` and `orphanPages` anomaly lists, and `checksumMismatches`. It supports the legacy v3 workspace backup shape plus extended export arrays (`workspaces`, `roles`, `users`, `folders`, `comments`, `approvals`, `assets`, `drawings`, `mcpTokens`, etc.). See `scripts/fixtures/surreal-backup.sample.json` for a complete fixture.

---

## Connecting AI Agents via MCP

1. Sign in to Lolobase, open **Admin Settings → MCP & Tokens** (`/_tokens`).
2. Click **New MCP Token**, select a workspace, scopes, and expiration, then copy your one-time `wkb_...` token.
3. Paste the prefilled snippet into your agent client:

```bash
claude mcp add --transport http wiki-kb http://127.0.0.1:5173/_mcp \
  --header "Authorization: Bearer wkb_YOUR_TOKEN_HERE"
```

Connected agents receive server `instructions`, built-in MCP prompts (`write_wiki_page`, `link_knowledge_graph`, `propose_page_update`), the `get_agent_guide` tool, and downloadable `SKILL.md` from `/_tokens`.

---

## Self-Hosting on Proxmox (Terraform + Zero-Downtime Deploy)

Declarative Proxmox LXC infrastructure (using `bpg/proxmox`), PostgreSQL provisioning, and a zero-downtime deployment script are included:

1. See [`infra/terraform/README.md`](infra/terraform/README.md) to configure gitignored `infra/terraform/terraform.tfvars` and apply the LXC + PostgreSQL/pgvector provisioning (`postgres_db_name`, `postgres_db_user`, `postgres_db_password` from your secret store).
2. `scripts/remote-install.sh` installs PostgreSQL + pgvector when missing, ensures the database/role and `pgcrypto`/`pg_trgm`/`vector` extensions, writes `DATABASE_URL`/`PG_*` into `/etc/wiki-kb/env`, and installs a compressed `pg_dump` backup cron under `/etc/cron.d/wiki-kb-pg-backup` with configurable retention (`PG_BACKUP_RETENTION_DAYS`, default 14 days). No database password is hardcoded; supply `POSTGRES_PASSWORD` or `POSTGRES_PASSWORD_FILE`, or let first setup generate a random password.
3. Configure `.deploy.local.json` (gitignored) with `proxmoxHost`, `ctId`, and `port`, then run `pnpm deploy:proxmox`. The pipeline runs `pnpm test` + `pnpm check` → builds locally → uploads artifact to staging → runs remote PostgreSQL provisioning/update → atomically swaps `build/` and `scripts/` (preserving `/etc/wiki-kb/env` and `/var/lib/wiki-kb`) → restarts `wiki-kb.service` → verifies HTTP & MCP health endpoints.

---

## Security Highlights

- Zero secrets exposed to client JS bundles (audited in build/test).
- Passwords are hashed with per-user scrypt salts; session tokens are stored as SHA-256 hashes with expiry and revoked on sign-out/role changes as applicable.
- MCP tokens are stored as SHA-256 hashes only, verified with timing-safe comparison, and isolated from browser session cookies.
- Rendered Markdown and diagram SVGs are sanitized server-side (`sanitize-html`); search highlights render safely without `{@html}`.
- `.gitignore` excludes local data (`/data`), `.env` files, SSH keys, `.deploy.local.json`, `*.tfvars`, and `*.tfstate*`.

---

## License

[MIT](LICENSE)
