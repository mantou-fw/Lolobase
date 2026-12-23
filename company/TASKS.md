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
| `T-20261223-12` | Phase 0 Staging Deployment, Health Check, Rollback Verification & `company/RELEASES.md` update | DevOps Bot | High | `T-20261223-11` (Gate 2 PASS) | Pending |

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
