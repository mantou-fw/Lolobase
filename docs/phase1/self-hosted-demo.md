---
title: Self-Hosted Demo Seed
description: Reproduce a bilingual Lolobase docs demo with interactive code blocks, hybrid search, a docs.json manifest and anonymous MCP.
tags:
  - phase-1
  - demo
  - self-hosting
---

# Self-Hosted Demo Seed

`pnpm demo:seed` imports the Markdown tree under `docs/` into a workspace as public pages, imports `docs/docs.json`, and leaves you with a demo that exercises every Phase 1 reader feature:

- Shiki-highlighted code blocks with titles, highlighted lines, line numbers, diff, wrap and expandable fences.
- Interactive `Tabs` and `CodeGroup` (with cross-block language sync).
- Mermaid diagrams hydrated on public pages.
- English and Traditional Chinese (zh-TW) pages that are searchable together.
- A manifest with navigation tabs, branding, exclusions and contextual page actions.
- Anonymous public MCP at `/w/demo/mcp` and the hybrid search API at `/w/demo/_api/search`.

## Prerequisites

- Node.js 22.15+ and pnpm 10+.
- PostgreSQL 15+ (tested with 17) with `pgcrypto`, `pg_trgm` and `vector` (pgvector 0.5+).
  - Or Docker Compose, which uses the single standard `pgvector/pgvector:pg16` image.
  - No PGroonga or pg_bigm extension is required.

## 1. Install and configure

```bash
pnpm install
cp .env.example .env
```

Edit `.env` for your database:

```dotenv
DATABASE_URL=postgres://lolobase_app:change-me@127.0.0.1:5432/lolobase
MIGRATION_DATABASE_URL=postgres://lolobase:change-me@127.0.0.1:5432/lolobase
PUBLIC_SITE_URL=http://127.0.0.1:5173
ORIGIN=http://127.0.0.1:5173
```

`MIGRATION_DATABASE_URL` (admin/owner) is used for bootstrap migrations, seed and role grants; `DATABASE_URL` is the non-superuser runtime role. Extensions must already be creatable/installed by the admin role, or pre-created by a superuser:

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;
```

## 2. Seed the demo workspace

```bash
pnpm demo:seed
```

Defaults: workspace `demo`, source directory `docs/`, manifest `docs/docs.json`. Override them as needed:

```bash
pnpm demo:seed --workspace demo --dir docs --manifest docs/docs.json
```

The command:

1. Runs `bootstrapDb()` (extensions, Drizzle migrations, default workspace/roles).
2. Creates the `demo` workspace if it does not exist (home page `index`).
3. Creates or updates every Markdown page found under `--dir` (unchanged pages are skipped).
4. Marks imported pages `visibility=public` + `status=published`.
5. Imports the `docs.json` manifest (navigation, branding, `exclude`, `contextual` actions).

Paths listed in the manifest `exclude` rules are not imported. Re-running the command is safe: unchanged pages are skipped and changed pages receive a new version (removing a source file does not delete the already-imported page).

## 3. Run the server

```bash
pnpm dev
```

Open:

- Demo docs home: <http://127.0.0.1:5173/w/demo>
- Traditional Chinese home: <http://127.0.0.1:5173/w/demo/zh-tw/index>

The first account you create on a fresh database becomes the administrator and can edit pages; anonymous visitors only see public pages.

## 4. Verify Phase 1 features

Search (also try the `Cmd/Ctrl+K` modal on any public page):

```bash
curl -s 'http://127.0.0.1:5173/w/demo/_api/search?q=%E7%A8%8B%E5%BC%8F%E7%A2%BC'
curl -s 'http://127.0.0.1:5173/w/demo/_api/search?q=shiki&tab=english&limit=5'
```

Markdown negotiation and discovery headers:

```bash
curl -sI http://127.0.0.1:5173/w/demo/index | grep -i '^link:'
curl -s -H 'Accept: text/markdown' http://127.0.0.1:5173/w/demo/index
```

Anonymous MCP (no token):

```bash
curl -s -X POST http://127.0.0.1:5173/w/demo/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Connect a client:

```bash
claude mcp add --transport http lolobase-docs http://127.0.0.1:5173/w/demo/mcp
```

Or use **Page actions → Add to Cursor / Add to VS Code** on a public page.

## 5. Optional: enable embedding-backed search

Lexical search (FTS + trigram/CJK bigrams) works without any model. To add the pgvector recall path:

```dotenv
EMBEDDING_API_URL=http://127.0.0.1:11434/v1/embeddings
EMBEDDING_MODEL=nomic-embed-text
# EMBEDDING_API_KEY=...   # only if your provider requires it
```

Then index the demo docs:

```bash
pnpm docs:reindex --workspace demo
# or seed + index in one command:
pnpm demo:seed --reindex
```

When embeddings are absent or the provider is unavailable, search automatically falls back to the 2-way lexical path.

## 6. Optional: Docker Compose

On a clean VM you can run the whole stack from the single `pgvector/pgvector:pg16` image:

```bash
cp .env.example .env
# set real POSTGRES_PASSWORD / APP_DB_PASSWORD / AUTH_DB_PASSWORD / secrets first
docker compose up -d --build
```

The Compose runtime image only contains the built app, so run the seed from your host checkout against the published PostgreSQL port (`127.0.0.1:5432` by default):

```bash
DATABASE_URL=postgres://lolobase_app:<APP_DB_PASSWORD>@127.0.0.1:5432/lolobase \
MIGRATION_DATABASE_URL=postgres://lolobase:<POSTGRES_PASSWORD>@127.0.0.1:5432/lolobase \
pnpm demo:seed
```

Then open <http://127.0.0.1:3000/w/demo>. If host port `5432` is taken, set `POSTGRES_PORT=5433` in `.env` and use `127.0.0.1:5433` above.

## Environment notes

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` / `MIGRATION_DATABASE_URL` | Runtime app role / admin bootstrap role. |
| `PUBLIC_SITE_URL` / `ORIGIN` | Canonical URLs, OpenGraph, sitemap and SvelteKit origin. |
| `WIKI_SESSION_SECRET` / `BETTER_AUTH_SECRET` | Session/cookie signing (auto-generated locally, set real values on shared hosts). |
| `EMBEDDING_API_URL` / `EMBEDDING_MODEL` / `EMBEDDING_API_KEY` | Optional OpenAI-compatible embedding provider. |
| `SEARCH_*` | Public search rate limits, query cap, limit defaults and cache TTL. |
| `MCP_*` | Public MCP body/batch/concurrency and rate limits. |
| `COPY_MARKDOWN_*` | Copy-page tracking rate limit and body cap. |

All limits have safe defaults; see [.env.example](https://github.com/mantou-fw/Lolobase/blob/main/.env.example) or the feature pages.

## Cleanup

The demo lives in its own workspace. Delete it from the workspace admin UI (`/_workspaces`) when you are done, or point the seed at a throwaway database while testing.

## Related

- [Code blocks, Tabs & CodeGroup, Mermaid](./code-blocks.md)
- [Public hybrid search](./public-search.md)
- [Anonymous public MCP](./public-mcp.md)
