# Lolobase — Architecture

Owner: **Dev Bot** (DevOps Bot owns deployment/infra sections).

## Stack (Baseline)

- **Runtime**: Node.js >= 22.15, ESM, TypeScript strict.
- **Framework**: SvelteKit 3 (`@sveltejs/adapter-node`), Svelte 5 runes, Vite 8.
- **UI**: Tailwind CSS v4, shadcn-svelte / bits-ui.
- **Data**: PostgreSQL (Drizzle ORM); required extensions `pgcrypto`, `pg_trgm`, `vector` (pgvector).
- **Tests**: Vitest (single server project, serialized DB specs), `pnpm check`, `pnpm docs:check`, `pnpm build`.
- **Config**: server-only private env (`src/env.ts`, `$app/env/private`).

## Data Access & Transactions

- `src/lib/server/db/client.ts` owns the singleton `pg.Pool` and Drizzle base database.
- `withTx(fn)` runs on a dedicated pooled connection using `AsyncLocalStorage`; nested calls use `SAVEPOINT`s on the same connection.
- Every repository/query path must resolve its executor through `getCurrentDb()` / `bootstrap.getDb()` / `openWorkspaceScope()` so calls inside `withTx()` stay on the active transaction connection (fix `T-20261223-03`). This is a prerequisite for transaction-local `set_config('app.org_id', ..., true)` and PostgreSQL RLS.
- `db` proxy and workspace-scope helpers bind to the active transaction dynamically; executors must never be cached across awaits/requests.

## Unified Content Pipeline (F1)

- `src/lib/server/services/content-pipeline.ts` is the single Markdown/MDX rendering and analysis pipeline built on `unified` + `remark-parse` + `remark-gfm` + `remark-math` -> `remark-rehype` -> `rehype-stringify`.
- One pass produces: sanitized HTML (existing `sanitizeRenderedHtml` XSS/SVG/protocol guards), plain Markdown (`markdown`), deterministic heading IDs/TOC (`toc`, `headings`), heading-delimited chunks with identical anchors, outbound link graph (`links`), and referenced asset UUIDs (`assetIds`).
- MDX components remain restricted to the 11 whitelisted components (`Callout`, `Steps`, `Step`, `Tabs`, `Tab`, `CodeGroup`, `CardGroup`, `Card`, `Accordion`, `AccordionItem`, `Snippet`) with snippet expansion budgets/cycle guards; unknown capitalized tags are escaped; no user JS/React execution (`D-20261223-03`).
- `src/lib/domain/reader/doc-chunking.ts` uses the remark AST (no regex heading scanner) and shares the slug algorithm with the renderer.
- `src/lib/server/services/markdown.service.ts` is a compatibility wrapper over the pipeline.

## Security Baselines

- All rendered HTML passes `sanitizeRenderedHtml` (tag/attribute allowlist, protocol checks, public docs internal-link blocking, asset URL rewriting).
- `marked` and direct `mdast-util-from-markdown` dependencies were removed from the rendering path; `htmlparser2` remains only for HTML tokenization utilities in guard/validation parsing.

## In Progress (Phase 0)

- T-20261223-03 (withTx binding) and T-20261223-07 (F1 pipeline) implemented and verified; remaining Phase 0 tasks (E16 Auth/RLS, F3/F4, E17 S3, E18 caching) tracked in `company/TASKS.md`.
