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

## Multi-Tenant Auth & Organization (E16 Part 1)

- `src/lib/server/auth.ts` configures Better Auth (`basePath: /_api/auth`) with `drizzleAdapter` over the dynamic Drizzle `db` proxy, `generateId: 'uuid'`, custom scrypt hash/verify (`scrypt$<salt>$<derived>`), and the Organization plugin (`requireEmailVerificationOnInvitation: true`, env-configurable `membershipLimit`).
- Drizzle tables map Better Auth models: `users` (user model, preserving UUIDs), `account`, `session`, `verification`, `organizations`, `member`, `invitation`. Legacy native `sessions` remains for existing bearer-token flows.
- Migration `drizzle/0010_phase0_e16_multitenant_auth.sql` is idempotent: adds Better Auth tables/columns, creates/seeds the `default` organization, backfills `account` credential rows from legacy `password_hash`, maps existing admins to organization `owner`, adds `organization_id` to all workspace-scoped tables with a BEFORE INSERT/UPDATE trigger populated from `workspace_id`, and scopes workspace uniqueness to `(organization_id, slug)`.
- `TenantContext { orgId, workspaceId?, userId?, source? }` lives in `src/lib/server/db/tenant-context.ts`; `withTx()` applies `set_config('app.org_id', orgId, true)` inside the transaction for RLS. Host/URL org resolution is in `src/lib/server/repositories/tenant-resolver.ts`.
- Native signup/login now writes credential `account` rows and organization membership; native login also verifies Better Auth-created credentials; Better Auth hooks provision workspace membership for new users. SvelteKit `hooks.server.ts` accepts Better Auth session cookies in addition to native tokens.

## PostgreSQL RLS (E16 Part 2)

- Migration `drizzle/0011_phase0_e16_rls.sql` enables and forces RLS on all workspace-scoped tables (`workspaces`, `settings`, `folders`, `pages`, `page_versions`, `page_links`, `tags`, `page_tags`, `comments`, `approvals`, `assets`, `drawings`, `notes`, `kanban_boards`, `kanban_columns`, `kanban_tasks`, `mcp_tokens`, `doc_chunks`, `reader_escalations`, `docs_events`, `search_analytics`, `sessions`, `workspace_members`, `roles`). Policy `tenant_isolation` uses both `USING` and `WITH CHECK` bound to `current_setting('app.org_id', true)::uuid`; global system roles (`organization_id IS NULL`) are read/write-visible to any tenant.
- App pool connections carry a session-level fallback `app.org_id` = default organization (`DEFAULT_SESSION_ORG_ID`) via libpq `options` for single-org compatibility; `withTx()` overrides it transaction-locally from `TenantContext` (`set_config('app.org_id', ..., true)`).
- App role requirement: `NOSUPERUSER NOBYPASSRLS` (verified in RLS tests). Better Auth uses a dedicated pool (`getAuthPool`/`authDb`, optional `BETTER_AUTH_DATABASE_URL`) separate from the tenant app pool.
- Pool options set `hnsw.iterative_scan=relaxed_order` (and migration sets it at DB level when permitted) so pgvector HNSW queries with RLS filters do not under-return.
- RLS tests: `src/lib/server/db/rls.spec.ts` (policy flags, cross-org reads/writes, unfiltered queries, pgvector iterative scan).

## Background Jobs & Unified Events (F2 / F4)

- `src/lib/server/jobs/queue.ts` wraps `pg-boss` v12 on PostgreSQL (`schema: pgboss`, auto-migrated on start). Every job payload requires a valid UUID `orgId` and (when present) `workspaceId`; retries use exponential backoff with queue defaults and singleton keys supported via send options.
- Built-in queues: `asset.delete`, `asset.reconcile`, `reader.reindex`. Typed handlers register via `registerJobHandler`; `startJobQueue({ worker:false })` supports producer nodes, `src/lib/server/jobs/worker.ts` provides worker-only startup, and `stopJobQueue()`/`closePool()` drain workers gracefully. Structured JSON logs cover start/complete/fail events.
- Migration `drizzle/0012_phase0_f4_events.sql` creates append-only `events(id, organization_id, workspace_id, type, actor_kind, actor_id, path, meta, created_at)` with required composite indexes, RLS policy, and idempotent backfill from `docs_events`, `reader_escalations`, and `search_analytics`.
- `src/lib/server/repositories/events.repo.ts` strips raw-IP meta keys and exposes `recordEvent`/`listEvents`. Tracked actions (`copy_markdown`, `mcp_tool_call`, `search`, `reader_escalation`) dual-write to `events` while preserving legacy tables used by `/_analytics`.

## Unified Read Visibility (F3)

- `src/lib/domain/page/page-access.ts` exports the single authoritative `canRead(reader, page)` policy with `anonymousReader()`, `internalReader()`, `authenticatedReader(role, scope)`, and `mcpReader(role, tokenScopes, scope)`.
- Policy: anonymous readers only read published `visibility=public` pages; authenticated callers require `pages:read` + role page rules and `pages:manage` for `private`; MCP callers additionally require the `mcp:read` token scope; tenant scope mismatches fail closed. `canViewPage()` is a compatibility wrapper delegating to `canRead`.
- All read channels route through `canRead`: public HTML/Markdown/llms/sitemap/public search/public assets (anonymous), internal pages/tags/graph/search (authenticated/internal), MCP tools/resources (MCP reader with token scopes), and Reader Assistant retrieval.
- Migration `drizzle/0013_phase0_f3_source_of_truth.sql` adds `workspaces.source_of_truth` (`database` | `git`, default `database`, CHECK constrained), exposed in workspace summaries and update workspace schema (D-20261223-04).

## Object Storage (E17)

- `src/lib/server/storage/object-store.ts` defines `ObjectStore` (`put/get/head/copy/delete/presignPut/presignGet`, optional `listKeys`) with `local` (zero-config flat-file preserving legacy disk behavior) and `s3` (AWS SDK, private bucket, 300s presigned PUT signing content-type + content-length, 60s presigned GET) drivers. Config via `ASSET_STORAGE_DRIVER` / `S3_*` env; helper `getAssetStorageCspOrigins()` adds the bucket/endpoint origin to docs CSP when S3 is enabled.
- Migration `drizzle/0014_phase0_e17_asset_storage.sql` adds `assets.driver`, `object_key`, `status` (`pending|ready|deleting|failed`), `sha256`, `etag`, `ready_at`, checks and indexes; legacy local rows backfill `object_key = stored_name`.
- Two-phase API: `POST /_api/assets/initiate` -> pending row + presigned PUT to `tmp/{orgId}/{wsId}/{assetId}` (or `PUT /_api/assets/:id/upload` for local); `POST /_api/assets/:id/complete` (idempotent) verifies remote head/size, `sniffAssetMime`/SVG/spoof checks via `resolveUploadMime`, SHA-256, copies to formal `org/{orgId}/ws/{wsId}/{assetId}`, marks `ready`, deletes tmp; `DELETE /_api/assets/:id/complete` aborts.
- Private download `GET /_api/assets/:id` requires `pages:read` + active workspace; S3 returns 302 to a 60s presigned GET with `Cache-Control: private, no-store`; local streams with the same no-store cache policy. Public assets remain workspace-scoped & `canRead`-filtered.
- Deletion: `removeAsset` sets `status=deleting` and enqueues `asset.delete` pg-boss job (worker deletes object before DB row); `deleteWorkspace` enqueues cleanup jobs for all assets before cascade. Daily `asset.reconcile` cron (pg-boss schedule) purges expired pending rows/objects, deletes orphan objects under org prefixes, and logs/alerts ready rows missing objects.
- `scripts/migrate-assets-local-to-s3.ts` (`pnpm assets:migrate-s3`) copies local files to S3 formal keys, verifies SHA-256/HEAD, flips `driver='s3'`, and retains local copies.

## Caching, Revisions & Public Read Path (E18)

- Migration `drizzle/0015_phase0_e18_revisions.sql` adds `workspaces.content_revision` and DB triggers that atomically increment it in the same transaction on `pages` insert/update/delete, workspace manifest/metadata updates, `docs-snippets` settings changes, and asset updates/deletes; `organizations.permission_revision` increments on `workspace_members`/`roles`/`member` mutations.
- `src/lib/server/cache/cache-store.ts` implements `CacheStore` with L1 `BoundedLruCache` (16 MB / 1000 entries), optional Redis L2 via `ioredis` (`REDIS_URL`), single-flight `cacheGetOrSet`, JSON-safe values, Redis outage backoff/graceful degradation, and metrics (`getCacheMetrics`: hits/L1/L2/misses/sets/errors/compute durations/L1 entries+bytes).
- `src/lib/server/cache/request-cache.ts` provides per-request memoization (wrapped around `resolve(event)` in hooks) so layout + page + root loaders share one revision check without cross-request caching.
- Public docs loaders use one workspace revision query (`findPublicWorkspaceCacheInfo` selecting workspace metadata + `content_revision` + manifest in one indexed row) then cache-aside L1/L2 entries keyed by `orgId`, `workspaceId`, `contentRevision` (plus path/version/origin/buildId): summaries/nav (never selects `pages.content`), rendered shell, rendered page HTML/TOC, plain `.md` record, and public asset-ref sets. Warm hits perform zero `pages.content` queries; cold page loads read at most one page content row. `getPublicPages` remains available for jobs/imports needing content.
- Public HTML headers use `Cache-Control: public, max-age=0, must-revalidate` (optional `s-maxage` via `PUBLIC_DOCS_CDN_MAX_AGE`) + `ETag` computed from `content_revision`, workspace/path and build id (`computePublicDocsEtag`); authenticated/private responses emit `Cache-Control: private, no-store` + `Vary: Cookie` and bypass shared L1/L2 cache writes. Snippet/manifest/page/asset mutations bump revision so the next request invalidates on every instance; identical paths in different organizations use distinct org/workspace cache keys.
- Public asset reference cache (`public-asset.service.ts`) keys on `orgId`, `workspaceId`, `contentRevision`, uses request F1 output, and reuses per-page rendered reference cache results so only changed pages re-render on revision bumps.

## In Progress (Phase 0)

- All Dev Bot Phase 0 tasks (`T-20261223-03`..`10`) implemented and verified locally; awaiting QA Gate 2 verification (`T-20261223-11`) and staging (`T-20261223-12`).
