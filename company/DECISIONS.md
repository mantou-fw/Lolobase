# Lolobase — Decisions Log

Append-only log of Founder decisions and approved product/technical assumptions. Never rewrite history; supersede earlier decisions with a new dated entry.

---

## 2026-12-23

### D-20261223-01 — Primary Target Audience
- **Decision**: Position Lolobase primarily for **external developer docs**, with internal team wiki / knowledge base as a secondary use case.
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Directly targets Mintlify's core use case while retaining Lolobase's differentiators (MIT open-source, single Node process + PostgreSQL, built-in Kanban/Notes/Drawings).
- **Implications**: Phase 2 prioritizes public docs parity, API reference, Git sync, CLI/importers, analytics, and private reader auth ahead of Phase 3 real-time collaborative editing (E6) and agent automations (E10).

### D-20261223-02 — Deployment & Business Model (Hosted SaaS)
- **Decision**: Build **Self-host + Multi-tenant foundation (E16 Better Auth + PostgreSQL RLS)** first; defer Hosted SaaS commercialization (billing, quotas, automated custom domain provisioning).
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Establishes clean tenant isolation early (avoiding costly later rewrites) without prematurely taking on payment/ops overhead.
- **Implications**: E16 delivers full org/workspace tenant isolation and RLS; SaaS billing/quota layers are explicitly out of scope for Phase 0–1.

### D-20261223-03 — MDX Custom JS Security Policy
- **Decision**: **Disallow executing user-supplied custom JS/React in MDX by default.** Support only whitelisted Svelte components; defer operator-opt-in custom components to P3.
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Lolobase is a multi-tenant system; executing arbitrary user JS creates severe XSS/sandbox isolation risks.
- **Implications**: 100% compatibility with Mintlify MDX files containing custom React components is explicitly out of scope. Importers and `validate` must report unsupported components with line numbers.

### D-20261223-04 — Content Source of Truth
- **Decision**: Each workspace selects **one exclusive Source of Truth**: either **Git-backed** or **Database-backed**.
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Eliminates complex bidirectional merge conflicts between Git pushes and Web Editor edits while supporting both Docs-as-Code teams and non-technical wiki teams.
- **Implications**: Add a workspace-level `source_of_truth` (`'database' | 'git'`) setting starting in Phase 0 schema/access work so E6 (Editor) and E7 (Git sync) enforce clear ownership rules.

### D-20261223-05 — Execution Phasing Strategy
- **Decision**: Execute **Phase 0 (Foundation)** first through full QA verification, then proceed to **Phase 1 (Reader Experience)**.
- **Approved by**: Founder (via Item 4, 2026-12-23)
- **Rationale**: Building the 4 foundation primitives (single content pipeline, job queue, unified visibility, unified events) plus E13.1, E16, E17, E18, and CI prevents rework across every subsequent epic. After Phase 1, validate with 3–5 early users before finalizing Phase 3–4 investment.
- **Implications**: Gate 1 covers the full Roadmap direction and detailed Phase 0 PRD & tasks. Phase 1 detailed tasks will be gated after Phase 0 passes QA.

### D-20261223-06 — Gate 1 Approval (Phase 0 Foundation PRD & Task Queue)
- **Decision**: Approved Gate 1 (`company/SPEC.md` and `company/TASKS.md` for Phase 0 Foundation — 12 atomic tasks `T-20261223-01` through `T-20261223-12`). Authorized writing `company/` documentation into the repository and initiating Phase 0 Wave 1 handoffs to Dev Bot, DevOps Bot, QA Bot, and Growth Bot (non-public positioning prep only).
- **Approved by**: Founder (via Item 4, 2026-12-23)

### Baseline Technical Facts Verified (2026-12-23, commit `8c603c6`)
- **FACT**: Stack is SvelteKit 3 (`@sveltejs/adapter-node`), Svelte 5, Vite 8, TypeScript 6, Tailwind CSS v4, Drizzle ORM, PostgreSQL (`pgcrypto`, `pg_trgm`, `vector`), Vitest, `pnpm`, Node `>=22.15`.
- **FACT**: `company/` directory did not exist at commit `8c603c6`.
- **FACT**: `db` proxy (`src/lib/server/db/client.ts:129-138`), `bootstrap.getDb()` (`src/lib/server/db/bootstrap.ts:195-200`), and `openWorkspaceScope`/`findWorkspaceScope` (`src/lib/server/repositories/workspace-scope.ts:37-51`) all bypass `withTx()`'s `AsyncLocalStorage` and must be fixed before PostgreSQL RLS can work.
- **FACT**: Loading `/w/<ws>/<path>` reads all public pages + `content` 3×; `/w/<ws>` root reads 4×; `/w/<ws>/_assets/<id>` also calls `listPublicPages` before cache lookup.
- **FACT**: Additional gaps vs. draft spec discovered during static audit (to track in Phase 1–2): public docs Mermaid is unhydrated on `/w/*`; `Tabs`/`CodeGroup` are static HTML only; OpenAPI try-it-out has a backend proxy (`/_api/openapi/try`) with no frontend UI; snippet variables and per-endpoint OpenAPI URLs do not exist.

### D-20261223-07 — Phase 0 SPEC Ambiguity Resolutions (`AMB-1`–`AMB-8` & Auxiliary Gate 2 Oracles)
- **Approved by**: Founder (`AMB-2` cross-org denial matrix & `AMB-5` `docs:check` warning severity, via Item 7, 2026-12-23) + Product Bot (remaining oracle clarifications consistent with Gate 1 PRD)
- **Context**: Resolves all 8 ambiguities (`AMB-1`–`AMB-8`) and 5 auxiliary clarification requests raised in `company/QA-GATE2-PLAN.md` (commit `98164c0`) prior to Gate 2 execution so Dev Bot and QA Bot share identical test oracles.
- **Resolutions**:
  1. **`AMB-1` + Manifest-Excluded Pages (`P_excl`) + Two-Layer Auth (`E16.3`)**:
     - **Public / anonymous channels**: Private, `draft`, `workspace`-visibility, and manifest-excluded (`P_excl`) pages are strictly invisible (HTTP `404` on `/w/*`, `.md`, public assets; absent from `llms.txt`, `llms-full.txt`, `sitemap.xml`, public search, Reader Assistant). Unauthenticated `/_mcp` returns HTTP `401` transport auth with zero tool access (anonymous public `/w/{ws}/mcp` is Phase 1 `E4.1`).
     - **Authenticated / token-scoped MCP channels**: Visibility is governed strictly by unified `canRead(reader, page)`; callers lacking permission or denied by `page_rules` get non-existent equivalence with zero title/content/existence leak.
     - **Internal `draft` visibility**: Under `canRead(reader, page)`, `draft` pages are visible only to workspace members with `pages:write`, `pages:review`, or `pages:manage` permissions (`viewer` role MUST NOT see `draft` pages).
     - **Two-layer authorization (`E16.3`)**: Strict deny — Better Auth organization membership alone NEVER auto-grants access to a workspace's internal pages; an explicit `workspace_members` row is required (missing row -> `404` / denied).
  2. **`AMB-2` — Cross-Organization Denial Matrix (Founder Approved)**:
     - **Cross-org non-public HTTP pages / APIs / assets**: MUST return HTTP **`404`** (never `403` and never redirect-to-login for already-authenticated cross-org probes on JSON APIs or HTML pages).
     - **Org B public published non-excluded docs & referenced public assets**: Remain readable as public docs on Org B's public URLs (including for users logged into Org A), strictly exposing zero private/draft/workspace data and respecting `AMB-3` cache isolation.
     - **MCP (`/_mcp`)**: Missing, invalid, expired, or revoked Bearer token -> HTTP **`401`** (transport auth). Valid Org A MCP token accessing any Org B non-public resource or cross-org workspace -> returns identical JSON-RPC error / `result.isError: true` ("Resource not found") as a non-existent resource, with zero title/content/existence/membership oracle leak, backed by PostgreSQL RLS returning 0 rows.
  3. **`AMB-3` — Authenticated Cache-Control Policy (Strict Reading)**:
     - Any request carrying authenticated session credentials (cookie/Bearer) — including requests to public `.md`, `llms.txt`, `llms-full.txt`, `sitemap.xml` — OR any private response (including `/_api/assets/<id>`) MUST emit `Cache-Control: private, no-store` (plus `Vary: Cookie` on routes serving both anonymous and authenticated callers) and MUST NEVER write to shared L1/L2 caches.
     - Only unauthenticated public responses emit `Cache-Control: public, max-age=0, must-revalidate` + `ETag` (`s-maxage` added only when CDN mode is explicitly enabled).
  4. **`AMB-4` — Canonical Unit Test Command**:
     - CI, Dev, and QA use `pnpm test` (`vitest run`), replacing the erroneous `pnpm test:unit -- --run` wording in `company/SPEC.md` (updated alongside this decision).
  5. **`AMB-5` — `validate` / `docs:check` Unsupported MDX Component Reporting (Founder Approved)**:
     - Included in Phase 0 (`T-20261223-07`): `docs-validation.service.ts` / `pnpm docs:check` MUST report unknown non-whitelist MDX components with exact **source line numbers** (excluding protected code fences and HTML comments).
     - Add `severity: 'error' | 'warning'` to `DocsValidationIssue`. In **Phase 0**, emit `unsupported_component` as a non-blocking **`warning`** (`ok: true`, exit `0`, printing file path, line number, and tag name; provide `--strict` flag to fail with exit `1` on warnings) so legitimate Phase 2 Mintlify components do not falsely break Phase 0 CI. Dangerous HTML/JS (`<script>`, `onerror=`, `javascript:`) remains stripped by sanitizer and fails security tests. Importers remain Phase 2 Out of Scope.
  6. **`AMB-6` — Physical Organization Table Name**:
     - Standardize on Better Auth's canonical Drizzle table name (`organization` unless Drizzle schema explicitly maps plural) and record the exact physical table name in `company/ARCHITECTURE.md` (`T-04`) so `T-10` revision bumps and QA `E16-CAT-2` bind identically.
  7. **`AMB-7` — PostgreSQL + pgvector Image**:
     - CI and Docker Compose both use `pgvector/pgvector:pg16` (pgvector `>= 0.8.0` supporting `hnsw.iterative_scan`, verified in `T-01`/`T-02` at commit `72a578a`); pin full immutable digest prior to production deploy.
  8. **`AMB-8` — CDN Mode & S3 CSP Policy**:
     - CDN mode is **off** by default (`s-maxage` omitted unless explicitly configured).
     - When `ObjectStore` uses the `s3` driver: HTML routes MUST emit a baseline `Content-Security-Policy` whose `img-src` / `media-src` / `connect-src` allow only the configured S3/CDN origin (never `*` and never adding `unsafe-inline` for scripts). Public `/w/<ws>/_assets/<id>` may either proxy-stream through the app (no S3 origin exposed) or 302 to S3/CDN (with CSP origin configured); Dev documents the chosen mode in `company/ARCHITECTURE.md`.
  9. **Auxiliary `.md` Endpoint Output (`F1.2.2`)**:
     - Public `/[...path].md` endpoints MUST serve the unified F1 pipeline's clean plain Markdown (consistent with `llms.txt` and copy-as-markdown, with snippets resolved and unsafe raw HTML stripped, preserving documented URL rewriting). Raw database Markdown remains editor-internal.
  10. **Auxiliary `pnpm docs:check` Scope**:
      - Scoped to product docs (`docs/` and workspace docs), NOT internal `company/` governance documents.
  11. **Auxiliary `/_mcp` & Upload Protection Thresholds (`SPEC.md` NFR `NEG-04` / `R-12`)**:
      - `/_mcp` is an externally reachable public-allowlisted endpoint subject to NFR bounds (env-configurable with these Phase 0 defaults):
        - Max request body: **1 MB** (HTTP `413`).
        - Max JSON-RPC batch size: **20** items per HTTP request (HTTP `400` / JSON-RPC `-32600`), executed with bounded concurrency (**max 4** concurrent DB ops per request to prevent `PG_POOL_MAX` starvation).
        - Rate limits: **120 req/min per token** (authenticated) and **60 req/min per IP bucket** (unauthenticated/invalid token; never persist raw IP in `events`), returning HTTP `429` with `Retry-After`.
      - `POST /_api/assets` enforces the `15 MB` cap before full memory buffering.

### D-20261223-08 — Phase 0 Gate 2 Conditional Acceptance & Phase 1 Gate 1 Activation
- **Approved by**: Founder (`e96` on QA Item 5 for Phase 0 Conditional Pass; `e74` on Product Item 9 for Phase 1 Gate 1, 2026-12-23)
- **Context**:
  - QA Bot issued Gate 2 Round 2 `CONDITIONAL PASS` on `59145c8` and confirmed via delta retest (QA commit `fd40e10`, `company/QA-GATE2-REPORT.md`) that `CONDITIONAL PASS` carries to `feat/phase0-foundation @ 6f9d97e7a5f879a5bf7325a17028fa34374dab0d` (including DevOps `a80c52d` and Dev GUC-spoof/smoke fixes, 0 Critical, 0 High, 0 new defects).
  - Product Bot routes `6f9d97e` under the Founder's existing `e96` conditional acceptance (**merge to local `main` + `T-20261223-12` staging ONLY**; NO production deploy until pre-Gate-3 Medium/Low fixes pass QA and Gate 3 Founder approval is granted).
- **Pre-Gate-3 Mandatory Carry-Forwards (tracked before Production Deploy)**:
  - Medium: `G2-M-04` (raw-IP legacy backfill), `G2-M-11` (concurrent `complete` flaky), `G2-M-12` (asset-delete recovery).
  - Low: `G2-L-01`, `G2-L-02`, `G2-L-03` (S3 CSP follow-ups).
- **Phase 1 Decisions Locked (`e74`, queued into active execution)**:
  1. **Single-Image Chinese Hybrid Search**: Stay on `pgvector/pgvector:pg16` (no `PGroonga` or `pg_bigm`); add `search_vector`, CJK `content_bigrams`, and `gin_trgm_ops` GIN index on `doc_chunks` with 3-way RRF (`k=60`) and automatic 2-way lexical fallback when embeddings are absent.
  2. **Public Anonymous MCP & Agent Discovery**: Reserve `/w/{ws}/mcp` as the canonical anonymous read-only MCP endpoint (reusing `/_mcp` limits, excluded from HTML cache, `no-store`); include `Accept: text/markdown` (`E4.4`) and HTTP `Link` discovery headers (`E4.6`) within Phase 1.
  3. **Phase 1 Gate 1 Approved**: `company/PHASE1-SPEC.md` and `T-20261223-13` through `T-20261223-23` are now active for Wave 1 handoff to Dev Bot.
- **Operational Worker Rule (Founder Instruction, 2026-12-23)**:
  - Do not spawn `antigravity` workers; use `--agent opencode --model opencode-go/subq-savant-1.4-free` for workers until lifted by Founder.

### D-20261223-09 — Phase 1 Gate 2 Oracle Clarifications (`AMB-P1-1`–`AMB-P1-11`)
- **Approved by**: Product Bot (reversible oracle clarifications aligned strictly with Founder-approved `D-20261223-07`, `D-20261223-08`, and `company/PHASE1-SPEC.md`; zero security downgrades)
- **Context**: Resolves all 11 `AMB-P1-*` ambiguities and auxiliary notes raised in `company/PHASE1-QA-GATE2-PLAN.md` (QA commit `dc38c5f`) prior to Phase 1 execution.
- **Resolutions**:
  1. **`AMB-P1-1` (Authenticated Search Cache Headers)**: Carry over `AMB-3` strict policy — authenticated requests to `GET /w/{ws}/_api/search` MUST BOTH bypass shared L1/L2 caches AND emit `Cache-Control: private, no-store` (+ `Vary: Cookie`). Unauthenticated public search responses emit `public, max-age=0, must-revalidate` (or short TTL cache server-side keyed on `content_revision`).
  2. **`AMB-P1-2` (`/w/{ws}/mcp` HTTP Methods)**: Anonymous public MCP is stateless read-only supporting `POST`, `GET`, and `OPTIONS`. `DELETE` is out of scope for Phase 1 and returns `405 Method Not Allowed`.
  3. **`AMB-P1-3` (`list_api_endpoints` Data Source)**: Reuse existing `/_mcp` `list_api_endpoints` OpenAPI parser filtered strictly to `anonymousReader()` / exposed public specs in the workspace. When no public OpenAPI spec exists, return `{ endpoints: [] }`. Per-endpoint URL pages remain Phase 2 (`E5.1`).
  4. **`AMB-P1-4` (`Accept: text/markdown` Negotiation)**: Deterministic rule — return `text/markdown; charset=utf-8` ONLY when `text/markdown` is **explicitly listed** (never triggered by `*/*` or `text/*`) with `q > 0` and strictly higher q-value than `text/html` (or when `text/html` is absent). If `text/markdown` and `text/html` tie (e.g., both `q=1`), serve HTML. Always include `Vary: Accept, Cookie`.
  5. **`AMB-P1-5` (`version`, `tab`, `lang` Search Params)**:
     - `version`: filters to matching configured manifest version slug; omitted/empty searches default version; unknown slug returns `{ results: [] }` (zero cross-version leak).
     - `tab`: filters to matching manifest navigation tab slug/label; omitted/empty searches all exposed tabs; unknown tab returns `{ results: [] }`.
     - `lang`: reserved optional param (no-op in Phase 1; strict locale filtering arrives in Phase 4 `E14`).
  6. **`AMB-P1-6` (Public Search API Limits)**: Env-configurable defaults: **60 req/min per hashed-IP bucket** (anonymous), **120 req/min per user** (authenticated), max query length **256 chars** (`400`), `limit` clamped/validated `1–50` (default `20`), `429` + `Retry-After` on overflow. Never persist raw IP.
  7. **`AMB-P1-7` (`copy-markdown` Limits)**: Env-configurable defaults: **30 req/min per hashed-IP bucket**, max request body **4 KB** (`413`), `429` + `Retry-After` on overflow. Never persist raw IP.
  8. **`AMB-P1-8` (Anonymous Search Telemetry Schema)**: Use `actor_kind: 'human'` (or `'bot'` if user-agent matches known bot/crawler) on `public_search` and `search_click` events; write `search_analytics` with nullable `user_id` (`query`, `resultCount`, `zeroResult`, `durationMs`, `clickedPageId`); record 1-based `position`, `path`, and `anchor` in `events.meta`. Never persist raw IP.
  9. **`AMB-P1-9` (`list_nav` Alias)**: Expose canonical tool name **`list_nav`** on `/w/{ws}/mcp` AND a thin read-only alias **`list_nav_tree`** returning identical output under `anonymousReader()` + `canRead` for compatibility with existing `/_mcp` docs/clients.
  10. **`AMB-P1-10` (`p95 < 300 ms` Benchmark Policy)**: Target threshold measured on a reproducible 1,000-page indexed `pgvector/pgvector:pg16` fixture. Missing indexes or full-table content scans are a FAIL; host-hardware timing slightly above `300 ms` with verified index plans (`EXPLAIN ANALYZE`) is recorded as a Performance Warning for investigation, not an automatic security blocker.
  11. **`AMB-P1-11` (CSP & SvelteKit Hydration Bootstrap)**: Zero inline `<script>` permitted in rendered Markdown/MDX output. Enable SvelteKit CSP `nonce` (preferred) or `hash` mode for SvelteKit's own hydration bootstrap script and propagate per-request nonce in `hooks.server.ts`. Never add `'unsafe-inline'` to `script-src`.
  12. **`RELEASES.md` Convention**: Add a `## Phase 1` section in `company/RELEASES.md` upon Phase 1 Gate 2 (`T-20261223-21`) and staging (`T-20261223-22`).
  13. **`G2-L-03` (S3 Presigned GET Header Policy)**: Primary public delivery remains app proxy-stream (`AMB-8`). Where 302 presigned GET is used (e.g., private `/_api/assets/<id>`), enforce safe `Content-Type` + `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment` for non-image MIME types (inline allowed only for sniffed `png/jpeg/gif/webp`).
