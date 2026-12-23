# Lolobase — Task Queue

Owner: **Product Bot** (each agent updates its own task status).
Pipeline: `Pending` → `In Progress` → `In Review` → `Completed` (or `Blocked`).
**Gate 1 Status**: APPROVED by Founder on 2026-12-23 (`D-20261223-06`). Wave 1 tasks (`T-20261223-01`, `T-20261223-02`, `T-20261223-03`, `T-20261223-07`) are active for handoff.

---

## Phase 0 — Foundation (`E13.1`, `E16`, `E17`, `E18`, `F1–F4`, `CI`)

| Task ID | Title | Owner | Priority | Dependencies | Status |
| --- | --- | --- | --- | --- | --- |
| `T-20261223-01` | Set up GitHub Actions CI (`pnpm check`, unit/integration tests with PG+pgvector, `docs:check`, `pnpm build`; fix `package.json` `test` script) | DevOps Bot | Critical | Gate 1 | Completed |
| `T-20261223-02` | Add production `Dockerfile`, `docker-compose.yml` (PG+pgvector + optional MinIO/Redis profiles), `.env.example`, and clean-VM startup README | DevOps Bot | Critical | Gate 1 | Completed |
| `T-20261223-03` | Fix `withTx()` `AsyncLocalStorage` transaction binding across `db/client.ts`, `db/bootstrap.ts`, and `repositories/workspace-scope.ts` + connection-affinity tests | Dev Bot | Critical | `T-20261223-01` | Pending |
| `T-20261223-07` | F1: Unify Markdown/MDX rendering onto a single remark/rehype AST pipeline (HTML, plain Markdown, heading chunks, TOC, link graph & asset refs) with XSS & zh-TW/en snapshot tests | Dev Bot | High | `T-20261223-01` | Pending |
| `T-20261223-03` | Fix `withTx()` `AsyncLocalStorage` transaction binding across `db/client.ts`, `db/bootstrap.ts`, and `repositories/workspace-scope.ts` + connection-affinity tests | Dev Bot | Critical | `T-20261223-01` | In Review |
| `T-20261223-04` | E16 Part 1: Integrate Better Auth + Organization plugin, preserve `scrypt$salt$hash` & user UUIDs, add `organization_id` + `TenantContext`, write idempotent data migration | Dev Bot | Critical | `T-20261223-03` | In Review |
| `T-20261223-05` | E16 Part 2: Enable `ENABLE`/`FORCE` PostgreSQL RLS with `set_config('app.org_id')`, non-BYPASSRLS app role, separate Better Auth pool, pgvector iterative scan check, and cross-org isolation tests | Dev Bot | Critical | `T-20261223-04` | In Review |
| `T-20261223-06` | F3: Implement unified `canRead(reader, page)` across HTML, `.md`, search, MCP, `llms.txt`, `sitemap.xml`, Reader Assistant & assets; add `workspaces.source_of_truth` (`database` \| `git`) | Dev Bot | Critical | `T-20261223-05` | In Review |
| `T-20261223-07` | F1: Unify Markdown/MDX rendering onto a single remark/rehype AST pipeline (HTML, plain Markdown, heading chunks, TOC, link graph & asset refs) with XSS & zh-TW/en snapshot tests | Dev Bot | High | `T-20261223-01` | In Review |
| `T-20261223-08` | F2 & F4: Integrate `pg-boss` job queue (mandatory `orgId` payload, graceful shutdown) and unified append-only `events` table (no raw IP; preserve `/_analytics`) | Dev Bot | High | `T-20261223-04` | In Review |
| `T-20261223-09` | E17: Implement `ObjectStore` (`local` + `s3` drivers), 2-phase presigned `tmp/` -> `complete` -> formal key upload (`sniffAssetMime` + SHA-256), async delete & daily reconcile jobs, and `local->s3` migration script | Dev Bot | High | `T-20261223-05`, `T-20261223-06`, `T-20261223-08` | In Review |
| `T-20261223-10` | E18: Eliminate 3×–4× public page `content` reads & asset full-page scans; add `content_revision`/`permission_revision`, `CacheStore` (L1 LRU + optional Redis L2), single-flight, `ETag`, `private, no-store` enforcement & cache metrics | Dev Bot | High | `T-20261223-06`, `T-20261223-07` | In Review |
| `T-20261223-11` | Phase 0 QA & Application-Security Verification (Gate 2): cross-org RLS & visibility leak tests, S3 MIME/abort/orphan tests, multi-instance & Redis-down cache tests, zh-TW/en pipeline checks, clean Docker boot test | QA Bot | Critical | `T-20261223-02`, `T-20261223-05`, `T-20261223-06`, `T-20261223-07`, `T-20261223-08`, `T-20261223-09`, `T-20261223-10` | Pending |
| `T-20261223-12` | Phase 0 Staging Deployment, Health Check, Rollback Verification & `company/RELEASES.md` update | DevOps Bot | High | `T-20261223-11` (Gate 2 PASS) | Completed |

---

## Execution Waves (Parallelism Guide)

- **Wave 1 (immediately after Gate 1)**: `T-20261223-01` (DevOps), `T-20261223-02` (DevOps), `T-20261223-03` (Dev), `T-20261223-07` (Dev — can branch independently while CI lands).
- **Wave 2**: `T-20261223-04` (Dev) -> unlocks `T-20261223-05` (Dev) & `T-20261223-08` (Dev) in parallel.
- **Wave 3**: `T-20261223-06` (Dev) -> unlocks `T-20261223-09` (Dev) & `T-20261223-10` (Dev) in parallel.
- **Wave 4 (Gate 2)**: `T-20261223-11` (QA Bot independent verification).
- **Wave 5 (Staging -> Gate 3)**: `T-20261223-12` (DevOps Bot).

---

## Upcoming Backlog (Not Active — Scheduled After Phase 0 Gate 2)

- **Phase 1 (Reader Experience)**: E1.1–1.3 (Shiki, code fence meta, copy button, interactive Tabs/CodeGroup, fix public Mermaid hydration), E3 (Public hybrid FTS + `pg_trgm` + pgvector search + `Cmd+K`), E4.1 (Anonymous public `/w/{ws}/mcp`), E4.3 (Contextual menu on public docs).
- **Phase 2 (Mintlify Replaceable)**: E1 remainder, E2, E5.1–5.3 (including OpenAPI Playground frontend UI & per-endpoint URLs), E7, E8, E11, E12.1–12.2, E13.2–13.3.
- **Phase 3–4**: Re-scoped with Founder after 3–5 early user trial following Phase 1.

---

## Phase 1 — Reader Experience (Approved Gate 1 — Active)

Active per `D-20261223-08` (Phase 1 Gate 1 Founder approval, 2026-12-23). Task rows below are taken from `company/PHASE1-TASKS.md`.

| Task ID | Title | Owner | Priority | Dependencies | Status |
| --- | --- | --- | --- | --- | --- |
| `T-20261223-13` | E1.1–E1.2: Server-side Shiki highlighting (light/dark dual theme) + code fence meta parsing (`title`, `{1,3-5}`, `showLineNumbers`, `diff`, `wrap`, `expandable`) + strict `sanitizer.ts` allowlist extension & XSS tests | Dev Bot | Critical | Phase 0 Gate 2 + Phase 1 Gate 1 | In Review |
| `T-20261223-14` | E1.3: Public markdown enhancer (`Copy` button on code blocks, accessible ARIA `Tabs` & `CodeGroup` with `localStorage` language sync, public `/w/*` Mermaid hydration with `hardenSvgElement`) + SvelteKit CSP nonce/hash verification | Dev Bot | Critical | `T-20261223-13` | In Review |
| `T-20261223-15` | E3 Part 1: Add `search_vector`, CJK `content_bigrams`, and `gin_trgm_ops` GIN index on `doc_chunks` (single `pgvector/pgvector:pg16` image) + wire real `reader.reindex` `pg-boss` worker on page publish/update | Dev Bot | Critical | Phase 0 Gate 2 + Phase 1 Gate 1 | In Review |
| `T-20261223-16` | E3 Part 2: Implement 3-way RRF (`k=60`: FTS + `pg_trgm`/CJK bigrams + pgvector cosine with 2-way fallback), `GET /w/{ws}/_api/search` (version/lang/tab filters, frontmatter `boost`, `CacheStore` 30–60s TTL, `canRead` + manifest exclude), and anonymous `search_analytics` + `events` logging | Dev Bot | Critical | `T-20261223-15` | In Review |
| `T-20261223-17` | E3 Part 3: Public `Ctrl/Cmd+K` search modal in `PublicDocsShell.svelte` (keyboard nav, match highlight, breadcrumbs, anchor jump, click tracking) + zh-TW/en eval fixture & 1,000-page p95 < 300ms benchmark | Dev Bot | High | `T-20261223-16` | In Review |
| `T-20261223-18` | E4.1: Public anonymous MCP `/w/{ws}/mcp` (reusing `/_mcp` body/batch/concurrency/hashed-IP limiter, read-only tools `search_docs`, `get_page`, `list_nav`, `list_api_endpoints`, `anonymousReader()` + `canRead` + manifest exclude, excluded from HTML cache in `hooks.server.ts`, `no-store`) | Dev Bot | Critical | `T-20261223-16` | In Review |
| `T-20261223-19` | E4.3 + E4.4/E4.6: `PublicPageActions.svelte` contextual menu (Copy page, View as Markdown, Open in ChatGPT/Claude/Perplexity, Copy MCP URL, Add to Cursor/VS Code), optional `docs.json` `contextual` config, rate-limited `POST /w/{ws}/_api/copy-markdown`, `Accept: text/markdown` (`Vary: Accept, Cookie`), and `Link` discovery headers | Dev Bot | High | `T-20261223-18` | In Review |
| `T-20261223-20` | Phase 1 User Documentation & Self-Hosted Demo Seed (update Lolobase's own docs covering Phase 1 features in zh-TW & English) | Dev Bot | Medium | `T-20261223-14`, `T-20261223-17`, `T-20261223-19` | In Review |
| `T-20261223-21` | Phase 1 QA & Application-Security Verification (Gate 2): Shiki/meta/Mermaid XSS & CSP tests, interactive Tabs/CodeGroup checks, zh-TW/en search recall & p95 < 300ms + private zero-leak, anonymous MCP E2E & cross-org/private 404 equivalence, Contextual Menu & `Accept: text/markdown` cache safety | QA Bot | Critical | `T-20261223-14`, `T-20261223-17`, `T-20261223-19`, `T-20261223-20` | Pending |
| `T-20261223-22` | Phase 1 Staging Deployment, Health Check & External Demo Readiness (`company/RELEASES.md`) | DevOps Bot | High | `T-20261223-21` (Gate 2 PASS) | Pending |
| `T-20261223-23` | Phase 1 Early-User Pilot Outreach Plan (3–5 external developer-docs teams; strictly non-public prep until Gate 3 & Gate 4) | Growth Bot | Medium | Phase 1 Gate 1 (prep only) | Pending |

---

## Pre-Gate-3 Carry-Forward Fixes (Mandatory Before Production)

From `D-20261223-08`: Phase 0 Gate 2 conditional acceptance carries these forward. They MUST be fixed and QA-retested before any production deploy (staging under `T-20261223-12` may proceed).

| Defect | Severity | Summary | Owner | Next Step |
| --- | --- | --- | --- | --- |
| `G2-M-04` | Medium | Raw-IP legacy backfill | Dev Bot | Fix, then QA retest |
| `G2-M-11` | Medium | Concurrent `complete` flaky | Dev Bot | Fix, then QA retest |
| `G2-M-12` | Medium | Asset-delete recovery | Dev Bot | Fix, then QA retest |
| `G2-L-01` | Low | S3 CSP follow-up | Dev Bot | Fix, then QA retest |
| `G2-L-02` | Low | S3 CSP follow-up | Dev Bot | Fix, then QA retest |
| `G2-L-03` | Low | S3 CSP follow-up | Dev Bot | Fix, then QA retest |
