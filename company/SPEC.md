# Lolobase × Mintlify Parity — Product Requirements Document (PRD)

- **Document Owner**: Product Bot (Senior Product Manager)
- **Status**: APPROVED (Gate 1 — Founder approved 2026-12-23)
- **Date**: 2026-12-23
- **Codebase Baseline**: Lolobase commit `8c603c657479ee4d18b028036f0de249a48e60ad` (verified via read-only audit)
- **Source Draft**: `Lolobase × Mintlify 功能追平 Spec.md` (Faith, 2026-12-23)
- **Approved Strategic Decisions**: See `company/DECISIONS.md` (`D-20261223-01` through `D-20261223-05`)

---

## 1. Problem Statement

**FACT**: Lolobase (commit `8c603c6`) already provides a working SvelteKit + PostgreSQL documentation and internal knowledge platform (Markdown/frontmatter, basic static MDX components, OpenAPI single-page rendering, internal FTS/`pg_trgm` search, `llms.txt`/`.md`, token-gated `/_mcp`, basic RAG Reader Assistant, pull-only GitHub sync, Kanban/Notes).

**FACT**: However, static audit against Mintlify's feature surface reveals two classes of blockers preventing Lolobase from serving as a credible Mintlify alternative for external developer docs:
1. **Structural foundation debt (blocks every feature epic)**:
   - Dual Markdown parsing (`mdast-util-from-markdown` + `htmlparser2` + custom linear MDX scanner + `marked` + separate regex `doc-chunking.ts`).
   - No background job queue (GitHub sync runs inline in webhook handlers; RAG reindexing requires manual CLI runs).
   - Fragmented visibility checks across HTML, search, MCP, `llms.txt`, Reader Assistant, and assets — high risk of cross-tenant or private-page data leaks.
   - No unified events table (existing `docs_events`, `search_analytics`, `reader_escalations` are siloed and incomplete).
   - Single-tenant schema with no organization isolation or RLS — and `db` proxy, `bootstrap.getDb()`, and `workspace-scope.ts` bypass `withTx()`'s `AsyncLocalStorage`.
   - Local-disk-only asset storage (`node:fs/promises`) preventing stateless/multi-instance deployment.
   - Severe public docs read amplification: 3× full public page + `content` queries per `/w/<ws>/<path>` request, 4× on `/w/<ws>` root, and full page reads on every public asset request.
   - No `Dockerfile`, `docker-compose.yml`, or CI workflow (`.github/workflows/`).
2. **Reader & developer-docs experience gaps (Phase 1–4)**:
   - No syntax highlighting, code fence meta, or copy button; public docs Mermaid is unhydrated; `Tabs`/`CodeGroup` are static-only; public search is in-memory substring `.indexOf()`; MCP requires a Bearer token (no anonymous public MCP); no contextual menu on public pages; OpenAPI Playground has a backend proxy but zero frontend UI.

Attempting to build reader-facing Mintlify features on top of the current architecture would cause repeated rework and create unacceptable security risks once multi-tenancy and private docs are introduced.

---

## 2. Target Audience

- **Primary (Founder Decision `D-20261223-01`)**: Engineering and DevRel teams publishing **external developer documentation** (API docs, guides, changelogs, AI/agent-accessible docs) who want Mintlify-grade reader experience with MIT open-source ownership and simple self-hosting.
- **Secondary**: Product and engineering teams using Lolobase as an **internal wiki / knowledge base** (benefiting from built-in RBAC, Kanban, Notes, and Drawings).
- **Operators / Self-hosters**: DevOps engineers deploying Lolobase on a single Node process + PostgreSQL (+ optional S3/R2 and Redis) via Docker Compose.

---

## 3. Business Opportunity

- **FACT (verified via Mintlify official docs referenced in source spec)**: Mintlify now offers both an internal knowledge base (`mintlify.com/docs/base/index.md`) and a self-host option (`mintlify.com/docs/deploy/self-host.md`). Therefore, "internal+external combined" and "self-hostable" alone are no longer unique differentiators.
- **Core Differentiation (FACT)**:
  1. **MIT open-source** with zero vendor lock-in.
  2. **Minimal operational footprint**: one Node.js process + PostgreSQL (with optional S3-compatible storage and optional Redis L2 cache).
  3. **Integrated team workflow**: built-in Kanban, Notes, and Drawings natively connected to docs (e.g., turning zero-result searches or doc feedback into tracked tasks).
- **ASSUMPTION**: Achieving parity on Phase 0 (production-grade foundation) + Phase 1 (reader & AI-agent experience) creates a demoable, self-hostable developer docs platform strong enough to validate adoption with 3–5 early external teams before investing heavily in Phase 3–4 (collaborative Yjs editor E6, full agent autopilot E10, enterprise SSO/SCIM E12).

---

## 4. Proposed Solution & Phased Roadmap

### 4.1 Multi-Phase Roadmap (Approved Phasing `D-20261223-05`)

| Phase | Scope | Exit Gate / Definition of Done | Status |
| --- | --- | --- | --- |
| **Phase 0: Foundation (This Gate 1 PRD)** | Foundation F1–F4, E13.1 (Docker/Compose), E16 (Multi-tenant Better Auth + PG RLS), E17 (S3 Object Storage), E18 (Caching + PG Revision Invalidation), CI Pipeline | Clean VM boots via single command (`docker compose up`); CI all green; cross-tenant RLS & visibility leak tests pass; public page load drops from 3–4× full reads to cached/indexed reads | **Approved (Gate 1 — Active)** |
| **Phase 1: Reader Experience** | E1.1–1.3 (Shiki, code meta, copy, interactive Tabs/CodeGroup, fix public Mermaid hydration), E3 (Public hybrid FTS/trigram/vector search + `Cmd+K`), E4.1 (Public anonymous MCP), E4.3 (Contextual menu) | Public docs site search, code blocks, and anonymous Claude/Cursor MCP access ready for live external demo & 3–5 user trial | Planned (Gate after Phase 0) |
| **Phase 2: Mintlify Replaceable** | E1 remainder (14 missing components, registry, snippet props, media), E2 (`docs.json`, themes, 404, a11y), E5.1–5.3 (per-endpoint OpenAPI URLs, Playground UI, `x-codeSamples`), E7 (GitHub App + previews + rollback), E8 (npm CLI + Mintlify/Docusaurus/GitBook importers), E11 (Human/AI analytics + feedback), E12.1–12.2 (private reader auth), E13.2–13.3 (custom domain, `/docs` subpath) | Successfully migrate one real Mintlify starter/production site with matching navigation and URLs | Planned |
| **Phase 3: AI & Collaboration** | E4.7 (Admin MCP), E6 (Visual/CodeMirror + Yjs + branches/suggestions), E9 (Streaming multi-turn Assistant, configurable embedding dim, `Assistant.md`, embed widget), E10 (BYOK `LLMProvider`, Agent tools, Autopilot PRs, Automations, Slack), E15 (Platform REST API `/api/v1`) | Code merge automatically generates a reviewable docs PR with safety/scope guarantees | Planned (re-scope after Phase 1 user trial) |
| **Phase 4: Enterprise & Long-tail** | E5 remainder (AsyncAPI/GraphQL/SDK), E12 remainder (SAML/SCIM/audit export/IP allowlist/page verification), E13.4–13.5 (PDF/offline zip/Helm), E14 (i18n/integrations/personalization) | Delivered selectively based on real customer demand | Backlog |

### 4.2 Verified Audit Discrepancies Captured for Phase 1–2
The baseline audit at commit `8c603c6` identified 5 gaps that differed from the initial draft spec and are explicitly tracked so nothing is lost:
1. **Mermaid on public docs (`/w/*`)**: `PublicDocsPage.svelte:86-89` injects raw HTML without `MarkdownContent.svelte`, leaving Mermaid unhydrated. -> **Fix in Phase 1 (E1)**.
2. **`Tabs` & `CodeGroup`**: Currently static HTML `<div>` blocks (`markdown-components.ts:413-462`) with zero client switching. -> **Make interactive in Phase 1 (E1.3)**.
3. **OpenAPI Playground**: Backend proxy (`/_api/openapi/try`) + SSRF guards exist, but **zero frontend UI** calls it. -> **Build Playground UI in Phase 2 (E5.2)**.
4. **Snippet props & per-endpoint OpenAPI URLs**: Confirmed absent. -> **Deliver in Phase 2 (E1.7, E5.1)**.
5. **Reusable search assets**: Internal wiki already has PG FTS (`search_vector`), `pg_trgm`, and `Cmd+K` (`CommandPalette.svelte`), and `doc_chunks` already has pgvector HNSW (1536-dim). -> **Reuse & unify in Phase 1 (E3)**.

---

## 5. Competitor Analysis

- **Mintlify (FACT, verified via official docs links in source spec)**:
  - **Strengths**: Mature developer-docs UX (syntax highlighting, interactive components, fast modal search, per-endpoint OpenAPI playground, contextual "Open in Claude/ChatGPT" menu, public MCP, GitHub App preview deploys, AI assistant & autopilot). Now also offers an internal knowledge base (`https://www.mintlify.com/docs/base/index.md`) and a self-host option (`https://www.mintlify.com/docs/deploy/self-host.md`).
  - **Weaknesses / Gaps for Lolobase**: Proprietary/closed ecosystem; pricing scales with enterprise/AI features (**ASSUMPTION** — pricing details not freshly audited here); does not include built-in project/knowledge tools (Kanban, Notes, Drawings) in a single MIT Node+PostgreSQL stack.
- **Docusaurus / GitBook / ReadMe (ASSUMPTION, high-level positioning)**:
  - Docusaurus is OSS and flexible but React/static-build-heavy without built-in multi-tenant DB/editor/AI/MCP out of the box.
  - GitBook and ReadMe are proprietary SaaS platforms with limited self-hosting and agent-native tooling.
- **Positioning Recommendation**: Compete head-on with Mintlify on external developer-docs polish and AI-agent readiness (Phase 1–2), backed by MIT open-source self-hosting simplicity (Phase 0) and native Kanban/Notes workflow integration (e.g., zero-result search -> Kanban task).

---

## 6. Functional Requirements (Phase 0 Detailed Scope)

### F1 — Unified Content Pipeline
- **F1.1**: Consolidate the current dual parser (`mdast-util-from-markdown` + `htmlparser2` + custom linear MDX scanner + `marked` + regex `doc-chunking.ts`) onto a single **remark / rehype AST pipeline**.
- **F1.2**: A single parse pass over a page document produces structured outputs:
  1. Sanitized HTML (preserving existing XSS/SVG/protocol protections from `sanitizer.ts`).
  2. Clean plain Markdown (for `.md` endpoints, `llms.txt`, copy-as-markdown).
  3. Heading-delimited search/RAG chunks with deterministic anchor IDs (replacing duplicate slug logic in `doc-chunking.ts`).
  4. Table of Contents (TOC) tree with consistent anchor IDs.
  5. Outbound internal/external link graph & referenced asset UUID list (eliminating regex/HTML re-scanning for public assets).
- **F1.3**: Preserve all 11 existing whitelisted MDX tags (`Callout`, `Steps`, `Step`, `Tabs`, `Tab`, `CodeGroup`, `CardGroup`, `Card`, `Accordion`, `AccordionItem`, `Snippet`), KaTeX math, wikilinks, and Mermaid code fence output. Enforce `D-20261223-03`: unknown tags or malicious props never emit executable HTML/JS.

### F2 — Background Job Queue
- **F2.1**: Integrate PostgreSQL-backed job queue (**`pg-boss`**) running in the same Node process (with clean shutdown hooks and optional worker-only mode for multi-instance deployments).
- **F2.2**: Every job payload MUST include `orgId` (and `workspaceId` when workspace-scoped), retry/backoff policy, idempotency/singleton key where appropriate, and structured status/error logging.
- **F2.3**: Establish typed job registry supporting Phase 0 jobs (asset S3 deletion, daily asset reconciliation) and ready for Phase 1–3 jobs (search/embedding reindexing, Git sync, build, notifications).

### F3 — Unified Visibility & Source-of-Truth Guard
- **F3.1**: Implement a single authoritative `canRead(reader, page)` domain policy module (handling anonymous public readers, authenticated org/workspace members with RBAC + `page_rules`, and token-scoped MCP callers).
- **F3.2**: Route **all** read channels through `canRead(reader, page)`: public HTML (`/w/*`), raw `.md`, `llms.txt` / `llms-full.txt`, `sitemap.xml`, public & internal search, MCP tools, Reader Assistant RAG retrieval, and asset visibility checks.
- **F3.3 (`D-20261223-04`)**: Add `source_of_truth` column (`'database' | 'git'`, default `'database'`) to `workspaces` so Phase 2 Git sync / Phase 3 editor workflows can enforce per-workspace single source of truth cleanly.

### F4 — Unified Events Table
- **F4.1**: Create append-only `events(id, organization_id, workspace_id, type, actor_kind, actor_id, path, meta, created_at)` table with composite indexes on `(organization_id, workspace_id, type, created_at)` and `(organization_id, workspace_id, created_at)`.
- **F4.2**: `actor_kind` supports `'human' | 'ai_agent' | 'bot' | 'system'`. Never store raw client IP addresses.
- **F4.3**: Emit unified events from existing tracked actions (`copy_markdown`, `mcp_tool_call`, `search`, `reader_escalation`) alongside or migrating cleanly from legacy `docs_events` without breaking `/_analytics`.

### E13.1 — Containerization & One-Command Boot
- **E13.1.1**: Add multi-stage production `Dockerfile` (Node 22, `pnpm`, SvelteKit `adapter-node` build, non-root user, healthcheck endpoint `/_health` or existing health route).
- **E13.1.2**: Add `docker-compose.yml` bringing up Lolobase + PostgreSQL (with `pgcrypto`, `pg_trgm`, `vector` extensions pre-enabled) + optional MinIO/Redis profiles, plus `.env.example` and README startup instructions.

### E16 — Multi-Tenant: Better Auth + PostgreSQL RLS
- **E16.1 (Prerequisite `withTx` fix)**: Fix `db` proxy (`src/lib/server/db/client.ts`), `bootstrap.getDb()` (`src/lib/server/db/bootstrap.ts`), and `openWorkspaceScope`/`findWorkspaceScope` (`src/lib/server/repositories/workspace-scope.ts`) so **every** DB call inside `withTx()` executes on the active transaction connection via `AsyncLocalStorage`.
- **E16.2 (Better Auth + Organization plugin)**:
  - Migrate auth to Better Auth with `drizzleAdapter(db, { provider: 'pg', schema })`, `generateId: 'uuid'`, custom `scrypt` hash/verify compatible with existing `scrypt$<32-hex-salt>$<128-hex-derived>` passwords, `organization` plugin (with `requireEmailVerificationOnInvitation: true`, configurable `membershipLimit` instead of hardcoded 100), and `sveltekitCookies(getRequestEvent)` last.
  - Preserve existing user UUIDs when migrating `users` -> Better Auth `user` + `account`; existing admins become organization `owner` in default organization.
  - Add `organization_id` to `workspaces` (change slug uniqueness from global `slug` to `(organization_id, slug)`), `mcp_tokens`, and all tenant-scoped tables.
- **E16.3 (Tenant Resolution & Context)**:
  - Resolve organization per request from URL or host (single-org self-host retains `/w/<workspace>` fallback); `activeOrganizationId` is UI default only (supports multi-tab different orgs).
  - Enforce 2-layer authorization: Better Auth organization membership AND Lolobase workspace role + page rules.
  - Refactor repository functions to accept `TenantContext { orgId, workspaceId, userId }` rather than slug alone.
  - Disable long-lived cookie session caching so member removal takes effect on the very next request.
- **E16.4 (PostgreSQL RLS — Defense in Depth)**:
  - Enable `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on all tenant-scoped tables with both `USING` and `WITH CHECK` policies bound to `current_setting('app.org_id', true)::uuid`.
  - Set `SELECT set_config('app.org_id', $1, true)` at the start of every tenant transaction.
  - App DB role MUST NOT have `SUPERUSER` or `BYPASSRLS`; Better Auth tables use a dedicated DB pool/role.
  - Verify pgvector index queries with tenant filter (test iterative index scan behavior so tenant filtering does not under-return results).
- **E16.5 (Zero-data-loss Migration)**: Idempotent migration path: backup note -> create default org -> nullable `organization_id` -> backfill -> `NOT NULL` -> migrate `users` to `user`+`account` -> invalidate legacy sessions -> enable RLS -> remove obsolete columns.

### E17 — Object Storage (S3) + PostgreSQL Consistency
- **E17.1**: Define `ObjectStore` interface (`put`, `get`, `head`, `copy`, `delete`, `presignPut`, `presignGet`) with two drivers: `local` (preserving current disk behavior for zero-config self-host) and `s3` (AWS S3 / Cloudflare R2 / MinIO compatible).
- **E17.2**: Extend `assets` schema with `organization_id`, `driver`, `object_key`, `status` (`'pending' | 'ready' | 'deleting' | 'failed'`), `sha256`, `etag`, `ready_at`. Formal key format: `org/{orgId}/ws/{wsId}/{assetId}` (never contains user filename; bucket strictly private).
- **E17.3 (Two-phase Upload)**:
  1. Server checks auth + permission + size quota (`MAX_ASSET_BYTES = 15 MB`), inserts `pending` row.
  2. Server issues 5-min presigned PUT to `tmp/{orgId}/{wsId}/{assetId}` signing content-type and size.
  3. Browser uploads directly to S3 (or falls back to server upload when `driver = 'local'`).
  4. Client calls `complete` endpoint (idempotent): server verifies via `head`, inspects bytes with existing `sniffAssetMime` + SVG rejection, computes SHA-256, copies to formal key, marks `ready`, deletes `tmp/` object. Formal key is never presigned for PUT.
- **E17.4 (Download & Deletion Consistency)**:
  - Keep `/_api/assets/<id>` URL; private assets verify `canRead` + `TenantContext`, then 302 to 60s presigned GET with `Cache-Control: private, no-store` (or stream on `local` driver).
  - Public assets (`/w/<ws>/_assets/<id>`) keep "referenced by exposed public page or branding" check via F1's persisted/cached asset reference index (no full-page table scan); add storage host to CSP when `s3` is enabled.
  - Deleting an asset updates `status = 'deleting'` and enqueues a `pg-boss` delete job in the same transaction; worker deletes object before deleting DB row.
  - Deleting a workspace or organization enqueues object cleanup before/alongside DB removal (never rely on DB cascade alone).
  - Daily reconcile job (`pg-boss` cron): purge expired `pending` rows/objects, clean orphan S3 objects, log/alert on `ready` rows missing S3 objects.
  - Provide migration script (`local` -> `s3`) that copies files, verifies SHA-256, flips `driver` per row, and keeps local copies until verified.

### E18 — Caching & PostgreSQL Revision Invalidation
- **E18.1 (Eliminate Duplicate Reads)**: Refactor `listPublicPages` and public docs layout/page loaders so sidebar/navigation queries NEVER select `pages.content`, and loading `/w/<ws>` or `/w/<ws>/<path>` performs at most 1 revision check + cached/single read (eliminating the current 3×–4× full-content reads and asset-request full scans).
- **E18.2 (Revision Versioning)**: Add `workspaces.content_revision` (bigint) and `organizations.permission_revision` (bigint), incremented atomically inside the same DB transaction on every relevant mutation (publish, unpublish, delete, path/visibility change, manifest/snippet update, asset delete, role/member change).
- **E18.3 (Layered Cache & Single-Flight)**:
  - Introduce `CacheStore` interface: L1 backed by existing `BoundedLruCache`, optional L2 backed by Redis (`none | redis`). Redis outage MUST degrade gracefully to L1/origin without failing requests.
  - All cache keys include `orgId`, `workspaceId`, and `content_revision` (plus `path`, `locale`, `buildId` for HTML/TOC).
  - Implement in-process single-flight deduplication so concurrent cache misses compute once.
  - Permission decisions cached strictly per-request (never shared across requests/users).
- **E18.4 (HTTP Caching & Telemetry)**:
  - Public HTML sets `ETag` (`content_revision` + `path` + `buildId`) and `Cache-Control: public, max-age=0, must-revalidate` (optional `s-maxage` only when CDN mode is configured).
  - Authenticated and private responses strictly emit `Cache-Control: private, no-store` and NEVER enter shared L1/L2 caches.
  - Record cache hit rate, miss compute duration, and L1 byte/entry usage metrics.

### CI Pipeline
- Add `.github/workflows/ci.yml` running on PRs and `main` pushes:
  - `pnpm install --frozen-lockfile`
  - `pnpm check` (SvelteKit sync + TypeScript check)
  - `pnpm test:unit -- --run` (fix `package.json` `"test"` script inconsistency where it shells out to `npm`)
  - `pnpm docs:check`
  - `pnpm build`
  - PostgreSQL service container for DB/RLS integration tests.

---

## 7. Non-Functional Requirements

- **Security & Tenant Isolation (Critical)**:
  - Zero cross-organization data leakage across every API, HTML, search, MCP, `llms.txt`, assistant, cache, and presigned URL path.
  - DB app role has no `SUPERUSER` / `BYPASSRLS`; RLS enforced at DB layer even if an app query omits `WHERE organization_id = ...`.
  - No raw IP logging in `events`; no executable user JS/SVG/unsafe protocol output from Markdown/MDX.
  - Public endpoints enforce rate limiting and payload size bounds.
- **Performance**:
  - Public page SSR reads zero unrequested `pages.content` blobs for sidebar/navigation.
  - Warm cache hit for public HTML/sidebar/manifest avoids DB content reads beyond a single indexed revision query.
  - Single-flight prevents thundering herd on cache miss.
- **Reliability & Operability**:
  - Clean VM startup via `docker compose up` with zero manual DB extension setup.
  - Redis unavailability degrades cleanly without 5xx errors.
  - All background jobs carry `orgId` and are idempotent/retry-safe.
- **Language Support**:
  - Both Traditional Chinese (繁體中文) and English content verified across pipeline (TOC anchors, chunking, plain Markdown, HTML rendering) and tests.

---

## 8. Acceptance Criteria (Given / When / Then)

### AC-F1 (Unified Content Pipeline)
- **Given** a Markdown/MDX document containing frontmatter, zh-TW and English headings, wikilinks, KaTeX, Mermaid, fenced code, asset images, and all 11 whitelisted components,
- **When** processed by the unified remark/rehype pipeline,
- **Then** one parse produces consistent HTML, plain Markdown, heading chunks, TOC, and referenced asset IDs with identical heading anchors, AND malicious props/unknown tags (e.g., `<script>`, `onerror=...`, `<CustomEvil />`) produce zero executable HTML.

### AC-F2 & AC-F4 (Job Queue & Events)
- **Given** a running Lolobase server with PostgreSQL,
- **When** a tenant-scoped job is enqueued and a tracked action (`copy_markdown`, `mcp_tool_call`, `search`) occurs,
- **Then** `pg-boss` persists and executes the job carrying `orgId` (retrying on transient failure), and `events` records the event with `organization_id`, `workspace_id`, `actor_kind`, and no raw IP.

### AC-E16 (Multi-Tenant Better Auth & RLS)
- **Given** two organizations (Org A and Org B) with separate users, workspaces, pages, assets, and MCP tokens,
- **When** an Org A user, MCP token, or background job requests any Org B endpoint or executes a test query deliberately omitting `WHERE organization_id = ...`,
- **Then** every cross-org HTTP/MCP request returns `404`, the unfiltered query returns 0 rows of Org B data under RLS, removing an Org A member invalidates access on the very next request, and existing pre-migration `scrypt$salt$hash` users can still log in.

### AC-F3 (Unified Visibility `canRead`)
- **Given** a private/draft page and a public published page in the same workspace,
- **When** queried via public HTML, `.md`, `llms.txt`, `llms-full.txt`, `sitemap.xml`, public search, MCP, Reader Assistant, and public assets,
- **Then** the private/draft page and its unreferenced assets are invisible across every single channel (identical response to non-existent resource).

### AC-E17 (S3 Object Storage & Consistency)
- **Given** `ObjectStore` configured with S3-compatible storage (MinIO/S3) and `local` driver,
- **When** a user uploads a valid asset, aborts an upload mid-flight, uploads a spoofed MIME/SVG file, calls `complete` twice, requests an asset from another org, or deletes an asset/workspace,
- **Then** valid uploads transition `pending -> ready` at `org/{orgId}/ws/{wsId}/{assetId}`; aborted uploads never become readable; spoofed MIME/SVG is rejected; duplicate `complete` is idempotent; cross-org presign is denied (`404`/`403`); deletion marks `deleting` and removes both S3 object and DB row; reconcile cleans expired `pending` and orphan objects.

### AC-E18 (Caching & Revision Invalidation)
- **Given** two Lolobase instances backed by the same PostgreSQL (with L1 only and with L2 Redis),
- **When** a public page is loaded, then unpublished or edited, or Redis is stopped, or two orgs share the same workspace/page path,
- **Then** loading `/w/<ws>/<path>` never reads `pages.content` for sidebar pages; the very next request after unpublish returns `404` on both instances; stopping Redis causes zero 5xx errors; identical paths across Org A and Org B never hit each other's cache; private/authenticated responses always carry `Cache-Control: private, no-store`.

### AC-E13.1 & AC-CI (Docker & CI)
- **Given** a clean checkout on a fresh host with Docker,
- **When** running `docker compose up` per README and opening a PR on GitHub,
- **Then** Lolobase boots with PostgreSQL extensions ready and passes health check, and GitHub Actions CI passes typecheck, unit/integration tests, `docs:check`, and build.

---

## 9. Out of Scope (for Phase 0 / Gate 1)

Explicitly deferred — **do not implement in Phase 0**:
- **Phase 1–4 user-facing features**: Shiki syntax highlighting / code fence meta / copy button / interactive Tabs & CodeGroup / Mermaid public hydration (Phase 1 E1.1–1.3), public hybrid search & `Cmd+K` (Phase 1 E3), public anonymous MCP & contextual menu (Phase 1 E4.1/E4.3), 14 new MDX components (Phase 2), themes/custom fonts (Phase 2), OpenAPI per-endpoint URLs & Playground UI (Phase 2), GitHub App write-back & preview deployments (Phase 2), npm CLI & importers (Phase 2), Yjs editor & branches (Phase 3), streaming Assistant & Autopilot agents (Phase 3), SAML/SCIM/i18n/Platform API (Phase 3–4).
- **Hosted SaaS billing, subscription quotas, and automated custom domain TLS provisioning** (`D-20261223-02`).
- **Executing user-supplied React/JS inside MDX** (`D-20261223-03`).
- **Simultaneous bidirectional Git + Web Editor editing with live conflict merging on the same workspace** (`D-20261223-04`).
- **PostgreSQL `LISTEN/NOTIFY` revision caching** (deferred per E18.5 until revision query latency is empirically measured as a bottleneck).
- **Non-GitHub Git providers** (GitLab/Bitbucket/Azure — P3).

---

## 10. Priority (RICE Scoring)

> **ASSUMPTION**: RICE scores below use relative 1–10 scales (`Reach`: 1–10 affected user/dev workflows, `Impact`: 0.25/0.5/1/2/3, `Confidence`: 0.5–1.0, `Effort`: person-weeks estimate). Phase 0 foundation epics also carry a **dependency multiplier** (blocking all downstream work).

| Workstream | Phase | Reach | Impact | Confidence | Effort (pw) | RICE Score | Rationale |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **CI + Docker (`E13.1`)** | 0 | 10 | 2 | 1.0 | 0.5 | **40.0** | Immediate safety net & 1-command self-host onboarding |
| **Caching & Read Fix (`E18`)** | 0 | 9 | 2 | 0.9 | 1.0 | **16.2** | Eliminates 3–4× full table content reads immediately |
| **Unified Visibility (`F3`) + Events (`F4`) + Queue (`F2`)** | 0 | 10 | 2 | 0.9 | 1.5 | **12.0** | Prevents security leaks & unlocks async sync/reconcile/analytics |
| **Unified Content Pipeline (`F1`)** | 0 | 10 | 2 | 0.85 | 1.5 | **11.3** | Eliminates dual parser debt before Phase 1 Shiki/components/search |
| **Multi-tenant Better Auth + RLS (`E16`)** | 0 | 10 | 3 | 0.8 | 2.5 | **9.6** | Mandatory structural foundation (`withTx` bug + tenant isolation) |
| **S3 Object Storage (`E17`)** | 0 | 7 | 2 | 0.9 | 1.5 | **8.4** | Required for stateless/multi-instance self-host & cloud deploy |
| **Phase 1: Reader UX (`E1.1-1.3`, `E3`, `E4.1`, `E4.3`)** | 1 | 10 | 3 | 0.9 | 3.0 | **9.0** | Highest external user value; demoable right after Phase 0 |
| **Phase 2: Mintlify Replaceable** | 2 | 9 | 3 | 0.75 | 8.0 | **2.5** | Unlocks real Mintlify migrations; execute after Phase 1 validation |
| **Phase 3: AI & Collaboration (`E6`, `E9`, `E10`, `E15`)** | 3 | 7 | 2 | 0.6 | 12.0 | **0.7** | High effort (Yjs + Agents); re-evaluate after 3–5 user trial |
| **Phase 4: Enterprise & Long-tail (`E12`, `E14`)** | 4 | 4 | 2 | 0.5 | 8.0 | **0.5** | Demand-driven only |

---

## 11. Risks & Dependencies

| Risk / Dependency | Severity | Impact | Mitigation |
| --- | --- | --- | --- |
| **`withTx()` bypassed in 3 places** (`client.ts`, `bootstrap.ts`, `workspace-scope.ts`) — FACT | Critical | RLS `set_config('app.org_id')` silently fails on pooled connections, causing cross-tenant leaks or empty reads | Isolate `T-20261223-03` as the very first DB task with dedicated connection-affinity unit/integration tests before any E16 work |
| **Better Auth migration breaking existing logins/sessions** — ASSUMPTION | High | Existing `scrypt$salt$hash` users locked out or orphaned from orgs | Keep exact `verifyNativePassword` scrypt verifier; preserve user UUIDs; automated migration test against seeded pre-migration DB fixture |
| **Better Auth default `membershipLimit: 100`** — FACT (per spec) | Medium | Larger self-hosted teams hit unexpected org cap | Explicitly configure `membershipLimit` via env/config with sensible high default for self-host |
| **pgvector HNSW + RLS/tenant filter under-returning** — ASSUMPTION | Medium | Filtered vector queries return fewer than `k` results in multi-tenant DBs | Add explicit multi-tenant pgvector test in E16 verifying `hnsw.iterative_scan` (`relaxed_order`) behavior |
| **Remark/rehype migration subtly altering existing MDX/KaTeX/wikilink rendering** — High | High | Regression on existing docs or XSS sanitizer bypass | Snapshot-test all 11 components, KaTeX, wikilinks, Mermaid, zh-TW anchors, and XSS vectors before replacing old pipeline |
| **S3 deletion / workspace cascade orphans** — Medium | Medium | Storage leaks or broken `ready` asset links | Two-phase `deleting` status + `pg-boss` delete worker + daily reconcile job + MinIO integration tests |
| **`package.json` `"test"` script shells out to `npm`** — FACT (`package.json:22`) | Low | Inconsistent CI behavior in a `pnpm` repo | Fix script to use `pnpm` / direct `vitest run` in `T-20261223-01` |

---

## 12. Recommendation to Founder (Gate 1)

**RECOMMENDATION**: Approve this **Gate 1 PRD** and the accompanying **Phase 0 Task Queue (`company/TASKS.md`, 12 atomic tasks)**.

Upon your Gate 1 approval, Product Bot will immediately:
1. Commit `company/DECISIONS.md`, `company/SPEC.md`, and `company/TASKS.md` into the `Lolobase` repository.
2. Hand off `T-20261223-01` (CI) & `T-20261223-02` (Docker/Compose) to **DevOps Bot** and `T-20261223-03` (`withTx` fix) + `T-20261223-07` (Unified content pipeline) to **Dev Bot** in parallel.
3. Share Phase 0 Acceptance Criteria (`AC-F1`..`AC-CI`) with **QA Bot** so independent verification/security test plans are prepared ahead of Gate 2.
4. Notify **Growth Bot** of Lolobase's locked positioning (`D-20261223-01`..`04`) to begin non-public positioning/competitive groundwork if desired (no publishing before Gate 3 & Gate 4).
