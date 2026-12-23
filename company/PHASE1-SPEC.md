# Lolobase × Mintlify Parity — Phase 1: Reader Experience PRD

- **Document Owner**: Product Bot (Senior Product Manager)
- **Status**: APPROVED (Phase 1 Gate 1 — Founder approved 2026-12-23; Queued behind Phase 0 Gate 2)
- **Date**: 2026-12-23
- **Codebase Baseline**: `feat/phase0-foundation` commit `89d073deb09a63552eefd349b4de71546a75b47d` (verified read-only)
- **Prerequisite**: Phase 0 Foundation (`company/SPEC.md`, `company/DECISIONS.md` `D-20261223-01`–`07`) passing Gate 2

---

## 1. Problem Statement

**FACT (verified on `feat/phase0-foundation @ 89d073d`)**: Once Phase 0 completes, Lolobase has a production-grade foundation (single remark/rehype pipeline, `pg-boss`, unified `canRead`, `events`, Better Auth + PostgreSQL RLS, S3 `ObjectStore`, revision-based `CacheStore`, Docker, CI). However, external developer-docs readers still encounter four immediate Mintlify parity gaps:
1. **Code blocks & interactive docs feel bare/broken**: Fenced code emits unhighlighted `<pre><code>`, fence meta (`title`, line highlights, line numbers, diff) is dropped, there is no per-code-block copy button, `Tabs`/`CodeGroup` are static stacked `<div>`s with zero interactivity, and Mermaid blocks on `/w/*` are completely unhydrated (raw code text).
2. **Public docs search is unusable at scale**: `searchPublicDocs` loads every public page's full `content` into memory and runs naive `.indexOf()` substring matching — no ranking, no typo tolerance, no CJK segmentation, no heading-anchor deep links, no `Cmd+K` modal, no JSON search API, and no `search_analytics` recording.
3. **AI agents cannot connect without a private Bearer token**: `/_mcp` requires an authenticated `Bearer wkb_...` token; there is no anonymous read-only `/w/{ws}/mcp` endpoint for Claude Code / Cursor / Codex users reading public docs.
4. **No public Contextual Menu / agent shortcuts**: `PublicDocsPage.svelte` has zero page actions (no Copy page as Markdown, View as Markdown, Open in ChatGPT/Claude/Perplexity, Copy MCP URL, or Add to Cursor/VS Code), no `Accept: text/markdown` content negotiation, and no `Link` discovery headers pointing to `llms.txt` / `.md` / `mcp`.

---

## 2. Target Audience

- **Primary (`D-20261223-01`)**: External developers reading Lolobase-hosted documentation (browsing code examples, searching in Traditional Chinese and English, copying snippets, connecting their AI coding agents via MCP).
- **Secondary**: Developer-docs authors / DevRel teams evaluating Lolobase as a self-hostable MIT Mintlify alternative during our post-Phase-1 3–5 team pilot.

---

## 3. Business Opportunity

- **FACT**: Phase 1 directly delivers the **first externally demoable Mintlify-parity experience** (polished code blocks, fast `Cmd+K` hybrid search, one-URL anonymous MCP, contextual AI menu) on top of Lolobase's MIT single-Node + PostgreSQL footprint.
- **ASSUMPTION**: Completing Phase 1 enables recruiting 3–5 real external pilot teams to validate product-market fit before committing ~20 person-weeks to Phase 3–4 (Yjs collaborative editor E6, Autopilot agents E10, enterprise SSO/SCIM E12).

---

## 4. Proposed Solution

Deliver 4 cohesive reader-experience workstreams cleanly layered on Phase 0's new primitives (`content-pipeline.ts`, `canRead`, `pg-boss`, `CacheStore`, `events`, `route-limits.ts`):

1. **E1.1–E1.3 — Server-Side Shiki, Fence Meta, Copy, Interactive `Tabs`/`CodeGroup`, Public Mermaid**:
   - Run **Shiki** server-side in `content-pipeline.ts` (dual light/dark themes via CSS variables; zero Shiki JS shipped to browser; amortized by E18's `CacheStore`).
   - Parse fenced code `meta` (`title="..."`, `{1,3-5}`, `showLineNumbers`, `diff`, `wrap`, `expandable`) into structured `data-*` attributes and extend `sanitizer.ts` with a strict allowlist (never allowing arbitrary HTML/JS).
   - Emit semantic ARIA markup (`role="tablist"`, `role="tab"`, `role="tabpanel"`, `hidden`) for `Tabs` and `CodeGroup`, hydrated by a lightweight bundled Svelte 5 public markdown enhancer (`$effect` + event delegation, CSP-safe under `script-src 'self'`): per-code-block copy button, interactive tab switching, `CodeGroup` language preference persisted in `localStorage`, and public `/w/*` Mermaid hydration reusing `MERMAID_INIT_OPTIONS` (`securityLevel: 'strict'`, `htmlLabels: false`) + `hardenSvgElement`.
   - Verify SvelteKit CSP nonce/hash handling when S3 CSP (`script-src 'self'`) is active — never weaken to `'unsafe-inline'`.

2. **E3 — Public Hybrid Search (FTS + `pg_trgm`/CJK Bigrams + pgvector RRF) & `Cmd+K` Modal**:
   - **Key Infrastructure Decision (RECOMMENDATION)**: Keep Lolobase on its single standard `pgvector/pgvector:pg16` Docker image (do NOT adopt `PGroonga` or `pg_bigm`, which are absent from `pgvector/pgvector:pg16` and would break single-image self-hosting). Instead, add `search_vector` (`tsvector` `'simple'`), `content_bigrams` (reusing `tokenizeSearchQuery()` CJK bigrams from `fuzzy-search.ts`), and `gin_trgm_ops` GIN index onto `doc_chunks` alongside its existing HNSW vector index.
   - Fuse 3 recall paths via **Reciprocal Rank Fusion (`score = sum 1 / (60 + rank)`)**: FTS (`ts_rank`), `pg_trgm` / CJK bigrams (`word_similarity`), and pgvector cosine (automatically degrading to 2-way lexical when embeddings are absent or unconfigured). Enforce `canRead(anonymousReader(), ...)` + manifest `exclude` filtering.
   - Replace the no-op `reader.reindex` `pg-boss` handler (`queue.ts:112`) with real async reindexing triggered on page publish/update (carrying `orgId` + `workspaceId`).
   - Expose `GET /w/{ws}/_api/search?q=&version=&lang=&tab=&limit=` returning `{ path, anchor, title, breadcrumb, snippet, score }`, wrapped in `CacheStore` (30–60s TTL keyed on `orgId`, `workspaceId`, `contentRevision`, `bypassCache` for authenticated users), recording anonymous `search_analytics` + `events` (`public_search`, `search_click` — no raw IP).
   - Mount a public `Ctrl/Cmd+K` search modal in `PublicDocsShell.svelte` (keyboard nav, match highlight, breadcrumbs, direct anchor jump, 120ms debounce).

3. **E4.1 — Public Anonymous MCP (`/w/{ws}/mcp`)**:
   - Add `src/routes/w/[workspace]/mcp/+server.ts` reusing `/_mcp`'s shared body-cap (1 MB), batch-cap (20), concurrency-cap (4), and hashed-IP rate-limiter (`getMcpIpRateLimiter`, 60 req/min default).
   - Exclude `/w/{ws}/mcp` from `isDocsHtmlRoute` in `hooks.server.ts` and emit `Cache-Control: no-store`.
   - Expose strictly read-only public tools backed by `anonymousReader()` + `canRead()` + manifest `exclude`: `search_docs` (powered by E3 hybrid search!), `get_page`, `list_nav` (consistent with Spec E4.1; alias `list_nav_tree` if helpful), and `list_api_endpoints`. Zero write tools; unknown/private/draft/excluded pages return identical non-existent response.

4. **E4.3 (+ E4.4/E4.6) — Contextual Menu, `Accept: text/markdown`, and Discovery Headers**:
   - Add `PublicPageActions.svelte` in `PublicDocsPage.svelte` header: **Copy page (Markdown)**, **View as Markdown** (`/w/{ws}/{path}.md`), **Open in ChatGPT / Claude / Perplexity**, **Copy MCP URL** (`/w/{ws}/mcp`), and **Add to Cursor / VS Code**.
   - Extend `.strict()` `docsManifestSchema` with an optional `contextual` config object (backward-compatible with existing `docs.json`).
   - Add rate-limited `POST /w/{ws}/_api/copy-markdown` recording `copy_markdown` into `docs_events` + unified `events` (`actor_kind: 'human'`, no raw IP).
   - Add `Accept: text/markdown` content negotiation (with `Vary: Accept, Cookie`) on `/w/[workspace]/[...path]` and HTTP `Link` discovery headers (`</llms.txt>; rel="llms"`, `</w/{ws}/{path}.md>; rel="alternate"; type="text/markdown"`, `</w/{ws}/mcp>; rel="mcp"`).

---

## 5. Competitor Analysis

- **Mintlify (FACT, from official docs index referenced in source spec)**: Provides Shiki code blocks with titles/highlights/diff/copy, interactive `CodeGroup` syncing language across blocks, `Cmd+K` hybrid search with breadcrumbs/anchors, public zero-token MCP per site, and contextual page menu ("Copy page", "Open in Claude/ChatGPT", "Connect MCP").
- **Lolobase Phase 1 Position**: Matches Mintlify on the 4 highest-visibility reader & AI-agent touchpoints while keeping MIT licensing, single Node + PostgreSQL (`pgvector/pgvector:pg16`), and built-in Kanban/Notes/Drawings.

---

## 6. Functional Requirements

### E1.1–E1.3 — Code Blocks, Interactive Components & Public Mermaid
- **E1.1**: Server-side Shiki highlighting in `content-pipeline.ts` supporting light and dark themes (CSS variables / dual-theme tokens; no client Shiki bundle).
- **E1.2**: Parse code fence meta: `title="..."` (or `filename`), `{1,3-5}` highlighted line ranges, `showLineNumbers` (line numbers), `diff` (`+`/`-` line markers), `wrap`, and `expandable` (collapsible long blocks).
- **E1.3**:
  - Every rendered code block has a working Copy button with visual feedback.
  - `Tabs` and `CodeGroup` emit accessible ARIA markup (`tablist`/`tab`/`tabpanel`, keyboard arrow navigation) and switch panels client-side; `CodeGroup` syncs and persists the reader's preferred language in `localStorage` across blocks/pages.
  - Public docs `/w/*` hydrate Mermaid blocks reusing `MERMAID_INIT_OPTIONS` (`securityLevel: 'strict'`, `htmlLabels: false`) + `hardenSvgElement`.
  - All client enhancement runs from bundled app modules (zero inline `<script>`); verify SvelteKit CSP nonce/hash compatibility when S3 CSP is active.
  - Sanitizer allowlist extension strictly permits only the required Shiki/fence/ARIA attributes; malicious props/raw HTML still stripped.

### E3 — Public Hybrid Search
- **E3.1**: Heading-level indexing in `doc_chunks` with deterministic anchor IDs linking directly to `#anchor`.
- **E3.2**: 3-way RRF (`k=60`): PostgreSQL FTS (`search_vector`), trigram + CJK bigram lexical matching (`pg_trgm` + `content_bigrams`), and pgvector cosine similarity; automatic fallback to 2-way lexical when embeddings are absent or provider is unconfigured.
- **E3.3**: Traditional Chinese (繁體中文) + English + mixed CJK/Latin search tested on a curated eval fixture (reordered words, 1-char typo, zh-TW/en mixed queries) without adding external PostgreSQL extensions beyond `pgvector/pgvector:pg16`.
- **E3.4**: `GET /w/{ws}/_api/search?q=&version=&lang=&tab=&limit=` returning `{ path, anchor, title, breadcrumb, snippet, score }`, rate-limited, cached in `CacheStore` (30–60s TTL, keyed by `orgId`, `workspaceId`, `contentRevision`; `bypassCache` for authenticated users).
- **E3.5**: Version, language (future-ready param), and tab filtering; frontmatter `boost` weight respected in ranking.
- **E3.6**: Public `Ctrl/Cmd+K` modal in `PublicDocsShell.svelte` with keyboard selection, matched term highlighting, breadcrumbs, and anchor navigation.
- **E3.7**: Record public query, result count, zero-result flag, duration, and clicked page/position into `search_analytics` (nullable `user_id`) and `events` (`public_search`, `search_click`; no raw IP).
- **E3.8**: Implement real `reader.reindex` `pg-boss` worker handler and enqueue it on page publish/update with `orgId` + `workspaceId`.

### E4.1 — Public Anonymous MCP
- **E4.1.1**: Expose `POST` / `GET` / `OPTIONS` at `/w/[workspace]/mcp` (Streamable HTTP JSON-RPC 2.0, `MCP_PROTOCOL_VERSION = '2025-03-26'`).
- **E4.1.2**: Tools: `search_docs`, `get_page`, `list_nav`, `list_api_endpoints` (strictly read-only; zero write tools).
- **E4.1.3**: Reuse `_mcp` body limit (1 MB -> `413`), batch limit (20 -> `400`/`-32600`), concurrency limit (4), and hashed-IP rate limit (`429` + `Retry-After`).
- **E4.1.4**: Resolve tenant/org via host + workspace via `[workspace]`; enforce `anonymousReader()` + `canRead()` + manifest `exclude`. Exclude from `isDocsHtmlRoute` in `hooks.server.ts` and emit `Cache-Control: no-store`.

### E4.3 (+ E4.4 / E4.6) — Contextual Menu & Discovery
- **E4.3.1**: `PublicPageActions.svelte` in `PublicDocsPage.svelte` header: Copy page (Markdown), View as Markdown, Open in ChatGPT / Claude / Perplexity, Copy MCP URL, Add to Cursor / VS Code.
- **E4.3.2**: Optional `contextual` toggle configuration in `docsManifestSchema` (`docs.json`) maintaining full backward compatibility.
- **E4.3.3**: Rate-limited `POST /w/{ws}/_api/copy-markdown` verifying page is public/published via `canRead` and logging to `docs_events` + `events` (`actor_kind: 'human'`, no raw IP).
- **E4.4**: On `/w/[workspace]/[...path]`, when request carries `Accept: text/markdown` (higher priority than `text/html`), return the F1 clean plain Markdown (`Content-Type: text/markdown; charset=utf-8`, `Vary: Accept, Cookie`, preserving `AMB-3` `private, no-store` for authenticated callers).
- **E4.6**: Add HTTP `Link` discovery headers on public docs HTML (`</llms.txt>; rel="llms"`, `</w/{ws}/{path}.md>; rel="alternate"; type="text/markdown"`, `</w/{ws}/mcp>; rel="mcp"`).

---

## 7. Non-Functional Requirements

- **Security**: Zero XSS via Shiki/fence meta/Tabs/CodeGroup/Mermaid; zero private/draft/workspace/manifest-excluded page leaks across public search, anonymous MCP, `Accept: text/markdown`, and `copy-markdown` tracking; zero inline `<script>` (preserve strict CSP `script-src 'self'`).
- **Performance**: Public search p95 `< 300 ms` on a 1,000-page workspace fixture (recommended target); Shiki highlighting runs server-side once per revision and hits `CacheStore` on warm reads.
- **Rate Limiting & Bounds**: All new public endpoints (`/w/{ws}/_api/search`, `/w/{ws}/mcp`, `/w/{ws}/_api/copy-markdown`) enforce payload caps and sliding-window rate limits without storing raw IP addresses.
- **Language Support**: Traditional Chinese (繁體中文) and English verified across Shiki titles/code, search eval set, TOC/anchor deep-links, MCP responses, and UI labels.

---

## 8. Acceptance Criteria (Given / When / Then)

### AC-P1-E1 (Code Blocks, Interactive Tabs/CodeGroup, Public Mermaid)
- **Given** a public docs page with fenced code (`title`, `{1,3-5}`, `showLineNumbers`, `diff`, `wrap`, `expandable`), `Tabs`, `CodeGroup` (JS + Python), Mermaid diagram, and an XSS injection attempt in fence meta/props,
- **When** rendered on `/w/<ws>/<path>` in light and dark mode (including with S3 CSP enabled),
- **Then** Shiki highlights code server-side with zero Shiki JS in client bundle, copy button copies clean code text, switching `CodeGroup` language persists across reload/other blocks, Mermaid renders hardened SVG (no `<script>`/`on*`), and XSS payload emits zero executable HTML.

### AC-P1-E3 (Public Hybrid Search & `Cmd+K`)
- **Given** a workspace with 1,000 public pages (zh-TW, English, mixed) plus private/draft/manifest-excluded pages, tested both with embeddings and without embeddings,
- **When** searching via `GET /w/<ws>/_api/search` and the `Ctrl/Cmd+K` modal with reordered words, 1-char typos, and mixed zh-TW/English queries,
- **Then** target pages/anchors rank in top results in both modes, private/draft/excluded pages NEVER appear, p95 latency is `< 300 ms`, authenticated requests bypass shared search cache (`private, no-store`), and anonymous query + click events are recorded without raw IP.

### AC-P1-E4.1 (Anonymous Public MCP)
- **Given** a public workspace with published, private, draft, and manifest-excluded pages across Org A and Org B,
- **When** an anonymous MCP client (e.g., Claude Code) connects using only `/w/<ws>/mcp` with no token and calls `list_nav`, `search_docs`, `get_page`, `list_api_endpoints`, or probes a private/draft/cross-org page,
- **Then** all 4 read-only tools succeed for public published non-excluded pages, zero write tools are exposed, private/draft/excluded/cross-org pages return identical non-existent responses, rate/body/batch limits enforce `413`/`400`/`429`, and responses carry `Cache-Control: no-store`.

### AC-P1-E4.3 (Contextual Menu, `Accept: text/markdown`, Discovery Headers)
- **Given** a public docs page on `/w/<ws>/<path>`,
- **When** a reader opens the contextual menu, clicks Copy page / View as Markdown / Copy MCP URL / Open in Claude/ChatGPT/Perplexity / Add to Cursor/VS Code, OR an agent requests `/w/<ws>/<path>` with `Accept: text/markdown`,
- **Then** every action works cleanly, copy triggers rate-limited `copy_markdown` event logging, `Accept: text/markdown` returns F1 clean plain Markdown with `Vary: Accept, Cookie`, and HTML responses include `Link` discovery headers pointing to `llms.txt`, `.md`, and `mcp`.

---

## 9. Out of Scope (for Phase 1)

Explicitly deferred to Phase 2–4:
- 14 additional MDX components (`Badge`, `Banner`, `Columns`, `Frame`, `Tooltip`, `Tree`, `Update`, `Expandable`, `ParamField`, `ResponseField`, `Panel`, `Color`, `Prompt`, `Visibility`) and generic Svelte component registry (Phase 2 E1.4–1.8).
- `docs.json` dropdowns/anchors/navbar/footer/themes/custom fonts/404 (Phase 2 E2).
- Per-endpoint OpenAPI URLs & Playground frontend UI (Phase 2 E5.1–5.3).
- Private-docs OAuth MCP (Phase 2 E4.2), `llms.txt` auto-sharding (Phase 2 E4.5), Admin MCP navigation/publish tools (Phase 3 E4.7).
- Configurable embedding dimensions beyond 1536 (Phase 3 E9.1) and PGroonga / `pg_bigm` custom Postgres images.

---

## 10. Priority (RICE Scoring)

> **ASSUMPTION**: Relative 1–10 Reach, 0.25–3 Impact, 0.5–1.0 Confidence, Effort in person-weeks.

| Workstream | Reach | Impact | Confidence | Effort (pw) | RICE Score |
| --- | --- | --- | --- | --- | --- |
| **E1.1–1.3 (Shiki, Meta, Copy, Interactive Tabs/CodeGroup, Mermaid)** | 10 | 3 | 0.9 | 1.0 | **27.0** |
| **E4.3 + E4.4/E4.6 (Contextual Menu, `Accept: text/markdown`, `Link` headers)** | 9 | 2 | 0.95 | 0.7 | **24.4** |
| **E4.1 (Public Anonymous MCP `/w/{ws}/mcp`)** | 9 | 3 | 0.9 | 1.0 | **24.3** |
| **E3 (Public Hybrid Search + `Cmd+K` + Async Reindex)** | 10 | 3 | 0.85 | 1.5 | **17.0** |

---

## 11. Risks & Dependencies

| Risk / Dependency | Severity | Mitigation |
| --- | --- | --- |
| **Phase 0 Gate 2 not yet passed** — FACT | Critical | Phase 1 Gate 1 may be reviewed now, but NO Phase 1 code or `company/` edits land until Phase 0 passes Gate 2 and merges to `main`. |
| **SvelteKit bootstrap inline script vs `script-src 'self'` CSP** — ASSUMPTION | High | Dedicated verification in `T-20261223-14`: enable SvelteKit CSP `nonce`/`hash` propagation if inline bootstrap exists; never weaken to `'unsafe-inline'`. |
| **CJK search precision without `PGroonga`/`pg_bigm`** — Medium | Medium | Build a real zh-TW + English + mixed eval fixture in `T-20261223-17` measuring recall/MRR on `pg_trgm` + `content_bigrams` + pgvector; only revisit custom PG extensions if eval misses quality bar. |
| **Static `/w/[workspace]/mcp` route colliding with a docs page literally named `mcp`** — Low | Low | Document `mcp` as a reserved top-level public route segment (alongside `_`-prefixed segments) in `page-path.ts` and `docs:check`. |
| **Shiki bundle/memory overhead for many languages** — Low | Low | Load Shiki server-side with lazy language loading / curated common grammar set + LRU cache; never ship Shiki to client. |

---

## 12. Recommendation to Founder (Gate 1 — Phase 1)

**RECOMMENDATION**:
1. Confirm keeping single-image `pgvector/pgvector:pg16` with `pg_trgm` + app CJK bigrams + pgvector RRF (avoiding `PGroonga`/`pg_bigm` custom image complexity).
2. Confirm reserving `/w/{ws}/mcp` as the canonical anonymous MCP URL and including lightweight E4.4 (`Accept: text/markdown`) + E4.6 (`Link` discovery headers) inside Phase 1.
3. Approve **Phase 1 Gate 1 PRD & Task Queue (`T-20261223-13`..`23`)** as **queued ready** — Product Bot will automatically commit Phase 1 into `company/SPEC.md` & `company/TASKS.md` and dispatch Wave 1 to Dev Bot (`opencode-go/subq-savant-1.4-free`) **immediately after Phase 0 passes Gate 2**!
