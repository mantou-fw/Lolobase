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
- **Mermaid, KaTeX, PlantUML & Kroki** — Render diagrams and math through a sanitized server-only proxy (`$...$`, ` $$...$$ `, ` ```mermaid `, ` ```plantuml `, ` ```graphviz `, ` ```d2 `, ` ```kroki:<type> `). Mermaid uses `htmlLabels: false` / `securityLevel: 'strict'` so labels stay as SVG `<text>`; rendered SVG is hardened with a strict tag/attribute allowlist in the browser before insertion.
- **Interactive Drawing Studio & Excalidraw Embed** (`/_draw`) — Draw vector diagrams in-app, import/export `.excalidraw` v2 JSON and SVG, and embed drawings in pages via ` ```excalidraw `. Scenes are stored as JSONB in `drawings.canvas_data`; parsed/rendered scenes strictly validate and clamp finite numeric/point/color/font fields with an explicit property whitelist and XML-escape every SVG interpolation.

### Collaboration, Auth & Access Control
- **Local Account Authentication** (`/_auth`) — Scrypt password hashing with per-user salts, opaque HttpOnly session cookies backed by SHA-256 token hashes in PostgreSQL, and automatic first-user admin assignment.
- **Full RBAC & Path-Scoped Rules** (`/_rbac`) — Built-in (`admin`, `editor`, `reviewer`, `viewer`) and custom roles, granular permissions, and `allow`/`deny` path rules (`exact`, `prefix`, `subtree`) enforced across UI, remote functions, search, graph, and MCP.
- **Comments, Inline Annotations & Pending Approvals** (`/_reviews`) — Quoted annotations, threaded replies, edit proposals, diffs, and approve/reject workflows.
- **Version History, Tags, Local Assets & JSON Backups** (`/_history/<path>`, `/_tags`, `/_assets`, `/_settings`).
- **Kanban Boards & Tasks** (`/_kanban`) — Keyed columns, fractional-rank task ordering with transactional moves/rebalance, checklists, due dates, and note extraction.

### Public Docs Mode, docs.json Manifest, Safe MDX, OpenAPI & SEO
- **Clean public Docs layout** - `/w/<workspace>/...` renders a read-only docs experience with manifest-driven sidebar navigation, versions, right-hand TOC, breadcrumbs, light/dark toggle, canonical/OpenGraph/Twitter metadata and cache headers. Only `visibility=public` + published + non-excluded pages are exposed; private/workspace/draft/missing paths return a uniform `404`. Public docs never mount the internal AppShell; anonymous HTML uses a public cache header, while authenticated HTML is `private, no-store` with `Vary: Cookie`. Internal `_edit`, `_reviews`, `_kanban`, `_notes`, `_rbac`, `_tokens` routes stay protected and are never rendered in public docs. Workspaces with no qualifying public pages render no shell and return `404`.
- **`docs.json` manifest** - Per-workspace JSONB manifest (`workspaces.docs_manifest`, migration `0004`) validated with a strict Zod schema (unknown fields rejected, bounded arrays/strings, unique and slug-valid group/tab/page/version/redirect entries, safe relative paths only, redirect self/loop rejection), imported/exported via permission-scoped remote commands (`workspaces:manage`). Admin import validates the strict schema and inline OpenAPI content; manifest navigation/openapi.page existence checks run in `docs:check`/webhook docs validation where the candidate and existing page sets are known. Supports branding (name/logo/hex colors/mode), navigation groups/tabs, versions, safe relative redirects (308 only when the source **and destination** are public+published+non-excluded pages; otherwise `404`; HTML redirect responses are `no-store`), `exclude` rules, and OpenAPI sources. Invalid **or non-object** (null/array/string/number/boolean) stored JSONB manifests fail closed (workspace exposes no public pages; sitemap logs and omits them). Empty navigation tabs and versions with unused `pathPrefix` entries are filtered from the public payload. Version object `id`/`slug` values and label-derived ids must be true lowercase slugs (`^[a-z0-9]+(?:-[a-z0-9]+)*$`). Public docs may reference embedded public assets (`/_api/assets/<uuid>`) and Kroki diagrams (`/_api/diagrams/kroki/...`); when rendering public docs, asset URLs are rewritten to workspace-scoped `/w/<workspace>/_assets/<uuid>` (preserving query/hash and rewriting safe manifest branding logo/favicon URLs too) and can be read anonymously only when the asset belongs to that workspace and is referenced by rendered output of an exposed public+published+non-excluded page or manifest branding (private/unreferenced/other-workspace assets return `404`). Kroki SVG rendering is anonymously available through a rate/size/concurrency-limited cached route with strict server-side SVG allowlist sanitization and `Content-Security-Policy: default-src 'none'; sandbox`. Internal `/_...` routes, malformed HTTP(S) schemes, encoded separator/backslash traversal tricks, and case-mismatched asset paths remain blocked. The public shell/page payload only contains derived branding/navigation/versions, never the raw manifest, OpenAPI spec, allowlist, exclude or redirect settings; `WorkspaceSummary` also omits `docsManifest`.
- **Safe MDX components + reusable snippets** - `Callout`, `Steps`, `Tabs`, `CodeGroup`, `CardGroup`, `Accordion` and `<Snippet>` / `{{snippet:name}}` render through the server-side sanitizer/whitelist; unknown components and malicious props/raw HTML safely degrade or strip. Raw embed `data-*` attributes are UUID/base64-validated and client hydration uses DOM nodes/`textContent` (no `innerHTML`); snippets reject prototype names (`constructor`/`__proto__`/`prototype`) and enforce recursion/depth/expansion budgets. Snippets are managed via permission-scoped remote commands and also expand in normal internal wiki pages.
- **Offline OpenAPI 3.x rendering** - JSON/YAML OpenAPI parser with bounded input/operation/schema caps, safe `$ref` resolution with a max depth/cycle guard, OpenAPI security-scheme auth derivation, and properly escaped cURL/JavaScript/Python examples renders endpoint groups, parameters, request/response schemas and code samples. Optional Try-it-out is disabled unless the workspace enables it **and** the operator `OPENAPI_ALLOWED_BASE_URLS` allowlist is configured. Manifest `openapi.allowedBaseUrls: []` (or omitted) inherits the full operator allowlist; a non-empty list only narrows it. The endpoint applies a coarse pre-body/DB per-client limiter (falling back to one fixed shared bucket when no trusted client address is configured, never trusting an unconfigured proxy `X-Forwarded-For`), rejects non-canonical IPv4 literal forms and encoded/`..` allowlist path bypasses, and returns the same uniform `404` as an unknown workspace for nonexistent workspaces, invalid manifests, or workspaces with zero exposed public pages. Its pinned-IP server-side proxy uses real HTTP/HTTPS with IPv4/IPv6 Host/SNI preservation, blocks IPv4/IPv6 private, loopback, link-local, metadata, mapped/compatible/translated/NAT64/6to4/Teredo targets and non-canonical IPv4 forms, rejects credentials/redirects, validates DNS with a timeout, and enforces request/response size, timeout, concurrency and per-workspace/IP rate limits.
- **SEO outputs** - Dynamic `/sitemap.xml` (public + published + non-excluded pages, configured `PUBLIC_SITE_URL` takes priority over `ORIGIN`/validated request origin) and dynamic absolute-sitemap `/robots.txt` disallowing internal routes while allowing public `/_api/assets/` and `/_api/diagrams/` paths.

### Phase 1 Reader Experience (E1 / E3 / E4)
- **Server-side Shiki code blocks (E1)** - Dual `github-light`/`github-dark` highlighting is rendered on the server into CSS variables (zero Shiki JS shipped to the browser). Fence metadata `title`/`filename`, `{1,3-5}`, `showLineNumbers`, `diff`, `wrap` and `expandable` become sanitized `data-*` attributes; unknown languages degrade to escaped text and oversized blocks fall back to plain text. Every block gets a client Copy button with feedback.
- **Accessible Tabs / CodeGroup + public Mermaid (E1)** - `Tabs` and `CodeGroup` emit ARIA `tablist`/`tab`/`tabpanel` markup, support arrow/Home/End/Enter/Space keys, and `CodeGroup` syncs the reader's preferred language through `localStorage` (`lolobase:code-group-language`) across blocks and pages. Public `/w/*` Mermaid diagrams hydrate client-side with `MERMAID_INIT_OPTIONS` (`securityLevel: 'strict'`, `htmlLabels: false`) and are hardened by the strict SVG allowlist before insertion; all enhancement runs from bundled modules (no inline scripts, CSP `script-src 'self'`).
- **Public hybrid search (E3)** - `GET /w/<workspace>/_api/search?q=&version=&lang=&tab=&limit=` fuses PostgreSQL FTS (`doc_chunks.search_vector`), trigram + CJK bigram lexical matching (`content_bigrams`) and pgvector cosine recall with Reciprocal Rank Fusion (`k=60`), automatically degrading to 2-way lexical when embeddings are absent. Filters, limits, `CacheStore` caching (anonymous) / `private, no-store` (authenticated), click tracking and a `Ctrl/Cmd+K` modal complete the reader flow. The index uses the single standard `pgvector/pgvector:pg16` image (`pg_trgm` + `vector`, no PGroonga/pg_bigm).
- **Async reindex (E3)** - Page create/update/delete enqueues the real `reader.reindex` pg-boss worker (tenant-scoped `orgId` + `workspaceId`, singleton per page); it is a no-op when no embedding provider is configured and remains idempotent.
- **Anonymous public MCP (E4.1)** - `/w/<workspace>/mcp` is a stateless, read-only Streamable HTTP MCP endpoint (`2025-03-26`) with `search_docs`, `get_page`, `list_nav`, `list_nav_tree` and `list_api_endpoints`. It reuses `/_mcp` body/batch/concurrency caps and hashed-IP rate limits, returns uniform not-found for private/draft/excluded/cross-org pages, exposes zero write tools, answers `DELETE` with `405`, and always sends `Cache-Control: no-store`.
- **Contextual page actions, Markdown negotiation & discovery (E4.3/E4.4/E4.6)** - Public pages offer Copy page, View as Markdown, Open in ChatGPT/Claude/Perplexity, Copy MCP URL and Add to Cursor/VS Code, configurable through the manifest `contextual` block. `Accept: text/markdown` is served only when explicitly preferred over `text/html` (`Vary: Accept, Cookie`), Copy page is tracked by the rate-limited `POST /w/<workspace>/_api/copy-markdown`, and HTML responses advertise `Link` relations for `llms.txt`, the page `.md` alternate and `/w/<workspace>/mcp`.
- **Bilingual docs + reproducible demo** - Product docs live under [`docs/`](docs/index.md) in English and Traditional Chinese (`docs/zh-TW/`), validated by `pnpm docs:check`, and double as the demo fixture seeded by `pnpm demo:seed` (see [`docs/phase1/self-hosted-demo.md`](docs/phase1/self-hosted-demo.md)).

### Agent-Ready Public Documentation (`/llms.txt`, `/llms-full.txt`, `/skill.md`, `/w/<workspace>/<path>.md`)
- **Unauthenticated, read-only endpoints** - Expose **only `visibility=public` pages** from a single workspace (default workspace unless a valid `?workspace=<slug>` is provided), with no private/internal metadata or secrets and public `Cache-Control` headers.
- **Mintlify-style discovery** - `GET /llms.txt` returns a Markdown link index (titles, canonical `.md` URLs, descriptions), `GET /llms-full.txt` returns merged full Markdown for the workspace, `GET /skill.md` returns product capabilities + API/MCP usage guide, and `GET /w/<workspace>/<path>.md` returns raw Markdown for a single public page (all non-public/missing pages return a uniform `404`).

### GitHub Webhook Docs Sync, CI `docs:check` & Autopilot Approvals
- **Signed GitHub webhook** - `POST /_api/webhooks/github` is the only exact anonymously allowlisted `/_api/` webhook route in `hooks.server.ts`; unlike `/_api/` API routes (which `hooks.server.ts` leaves to enforce their own auth and return `401`), the webhook verifies `X-Hub-Signature-256` HMAC-SHA256 over the raw body using `GITHUB_WEBHOOK_SECRET` (timing-safe compare; fails closed with `503` when unset). A pre-HMAC per-IP rate limit runs first; oversized bodies return `413`; only `ping`, `push`, and `pull_request` are processed, unknown events return `202 ignored`, invalid JSON returns `400`. Delivery IDs (`X-GitHub-Delivery`) are deduplicated with TTL, and per-repo/branch last-synced state rejects stale/out-of-order push replays before any page, manifest, or deletion mutation.
- **Repository routing** - `GITHUB_SYNC_REPOS_JSON` maps GitHub `full_name` to `{ workspaceSlug?, branches?, docsRoot? }` (full names case-insensitive; when set it is an allowlist; omitted repos are ignored; fallback workspace `GITHUB_SYNC_WORKSPACE_SLUG`/`default`). The payload can never choose a workspace, and missing workspaces are rejected (`400`). Branch pushes follow the configured `branches` allowlist; optional `GITHUB_SYNC_TOKEN` authenticates GitHub Contents API reads (`GITHUB_API_URL` supports GitHub Enterprise/tests).
- **Replay protection** - Every synced SHA is permanently recorded in `github_sync_commits`; any replay of an already-synced SHA (including the current last SHA, with or without `X-GitHub-Delivery`, or after delivery TTL expiry) is an idempotent no-op and cannot modify pages, manifests, or unpublish files. Delivery claims have `processing`/`completed`/`failed` states, a stale-processing timeout, and per-claim tokens so a stale claimant cannot complete/fail a newer claim. Freshness is fail-closed: first sync for a repo/branch bootstraps, fast-forward (`payload.before === lastSha`, non-forced) is accepted, and every other push (forced, missing/equal timestamps, mismatched `before`, diverged) must be confirmed by GitHub compare API with `status === "ahead"`; `identical` is a no-op and `behind`/`diverged` never write. GitHub compare API failures/timeouts/malformed/oversized/ambiguous responses return `status: "failed"` (`503` with `Cache-Control: no-store` and no secret/token leakage), record `resync_required` plus the pending `resync_sha`, and block newer pushes and PR validation on that repo/branch until the pending SHA is retried successfully or an operator resets state; failed deliveries remain retryable by GitHub. If the pending SHA retry itself compares as `identical`/`behind`/`diverged`, it remains ignored/stale with explicit `pnpm github:sync-reset --repo ... --branch ... --reset` guidance and the marker stays active until operator review. Per-file contents fetch/write failures similarly return `failed` (`503`), fail the delivery, and never advance sync state/history until a retry succeeds. Force-rewinds to older SHAs and same-SHA resyncs are rejected by default; an operator must explicitly run `pnpm github:sync-reset --repo <owner/name> --branch <branch> --reset` (`scripts/github-sync-state.ts`, clears sync state/history and delivery claims scoped to that repo+branch) after review, then re-deliver/sync intentionally. Legacy pre-migration `0009` delivery rows keep `branch=''` (not matched by branch-scoped reset) and age out via the 24h delivery TTL.
- **Push sync** - Reads changed paths from commits/head, fetches file contents through the GitHub Contents API, validates and imports `docs.json` through the strict manifest schema (invalid manifests never overwrite the stored manifest; inline object OpenAPI content is validated as OpenAPI 3.x just like admin imports), syncs `*.md`/`*.mdx` under `docsRoot` to pages with YAML frontmatter parsing/validation (MDX body preserved), rejects path traversal/unsafe paths, unpublishes removed docs to `draft` without hard-deleting pages, and skips unchanged pages so no redundant versions are created. Manifest navigation/openapi.page-reference validation runs against the merged candidate/existing page set before persistence (a manifest-only push referencing pages from the same push succeeds); a page-reference failure or multiple distinct manifest candidates (`docs/docs.json` + `docs.json`) in one push returns `failed` (`503`), leaves the stored manifest, pending page add/modify/unpublish mutations, and sync state unchanged, and fails the delivery so it can be retried (including with the same delivery ID). Partial file-operation failures never advance state or complete the delivery; the failed delivery or a fresh delivery can retry the same pending SHA. Manifest import occurs before later file writes, so a later per-file failure can leave the manifest persisted while sync state is not advanced (retry is idempotent). Validation-only findings (dead links, invalid frontmatter/OpenAPI, invalid manifest JSON/schema/OpenAPI) on pushes return `processed` with `ok:false` and advance state, while manifest navigation/openapi.page-reference failures fail closed as described above; PR validation reports findings as `processed` with `ok:false` without mutating anything. Pushes exceeding the `MAX_PUSH_FILES` fan-out limit are rejected and record a `resync_required` state marker so later small pushes cannot silently skip the unsynced commit files until manual reset. Returns a structured JSON report (`files`, `pages`, `manifest`, `validation`, `errors`).
- **PR Autopilot suggestions** - Pull requests are blocked with `failed`/`503` while a repo+branch `resync_required` marker is pending; payloads missing/empty `base.ref` are rejected fail-closed (no branch allowlist/resync-gate bypass). They use the head repo/SHA for contents reads, validate changed docs/OpenAPI files including manifest-only navigation/openapi.page references, and never mutate pages directly. Validation findings (including invalid manifest references or ambiguous multiple manifest candidates) are reported with `ok:false`; docs-only/manifest-only PRs with validation failures create no proposal, while src/OpenAPI-changing PRs still create pending proposals with the validation notes recorded in metadata. Contents fetch failures return `failed` rather than completing delivery. Pull requests changing OpenAPI specs (`openapi*.json|yaml|yml`, `docs/api/**`, `*.openapi.*`) or core code (`src/**`) create a deterministic pending approval proposal (`source: github_pr_autopilot`, source key `github_pr:<repo>#<number>:<headSha>`, metadata with repo/PR/SHA/title/suggested diff/endpoints); docs-only PRs create none. Repeated deliveries are idempotent. Approving through the existing approvals flow (`approvals:review`) updates an existing page or creates the target page with a new version; rejecting changes nothing.
- **Docs validation edge cases** - `pnpm docs:check` uses one render source: each Markdown body (after frontmatter parsing) is parsed with `mdast-util-from-markdown` (CommonMark AST) and rendered once through the same production pipeline as pages/public docs (wiki-link rewrite, inline math, MDX components with shared budget/stack, marked, sanitizer). The AST is the single structural source for protected ranges (`code`/`inlineCode`, HTML comments, and paired raw `<pre>`/`<script>`/`<style>`/`<textarea>` blocks or inline tags found by a streaming `htmlparser2` parser), complexity (`max 2,000,000 chars`, `max 50,000 AST nodes`, `max 64` nested list/blockquote containers, `max 64` nested raw HTML wrapper tags), the first top-level Markdown H1 title, and source-line positions. Only extracted analysis (heading ids from rendered HTML, links, first top-level H1; not rendered HTML) is retained in a bounded LRU cache (512 entries / 16M estimated chars). Sanitized HTML from `htmlparser2` supplies real `<a href>` links and heading ids; relative internal links resolve from the current page directory (`api/ref.md`/`./api/ref.md`/`../api/ref.md`), root-relative `/...` links from the page root, and anchors validate against rendered heading ids (frontmatter is not rendered). Validation follows renderer behavior for list/ordered/nested fenced and indented code, trailing blockquotes/EOF, MDX `<Callout>`/`<Card href>` and reference/wiki links, HTML comments/script/style/textarea/div/unknown MDX/DOCTYPE/PI/CDATA (only actual output anchors/headings count), uppercase tags, escaped/nested-bracket links, angle destinations, single/double titles, linked images, entity-decoded ids and duplicate slugs. Sanitizer-stripped/unsupported schemes (`javascript:`, `data:`, `ftp:`, malformed `http:`) do not survive as clickable `<a href>` output (the sanitizer removes or rewrites the anchor/href) and are intentionally not reported (authors must use `http`/`https`/`mailto`/`tel`); external `http`/`https`/`mailto`/`tel` links validate format. H1 title fallback accepts only the first top-level Markdown H1 from the AST, using full named/numeric HTML entity decoding (`&mdash;`, `&copy;`, `&rsquo;`, numeric forms), whitespace/`&nbsp;` normalization, and inline code/image spacing consistent with the renderer audit heading `.text` (via `htmlparser2`-parsed visible text); raw `<h1 id="...">`, MDX/snippet bodies, blockquotes/lists, and raw HTML wrappers (`<section>`/`<details>`/`<div>`) do not qualify, and inline HTML attributes containing `>` do not truncate heading text. Empty `---\n---` frontmatter is valid; unused reference definitions are not rendered and not validated; duplicate reference definitions are first-wins; `<img src>` local existence is not checked (existing asset policy applies at render time); OpenAPI files outside `docsRoot` are skipped. A stateless O(n) pre-parse rejects documents >2,000,000 chars or >50,000 lines, >30,000 raw `<`, >30,000 raw `[`, >30,000 raw backticks, >5,000 `*`/`_` emphasis markers, per-line leading container marker tokens >512 (mixed blockquote/list markers including 4-space continuations and `> - `/`- > ` patterns), leading indentation >512 columns, and repeated same-character delimiter runs >512 chars (`*`/`_`/`~` pre-parse; backtick/`[`/`]`/`<`/`>` against AST protected ranges). Recognized wiki syntax is normalized to its display label at the same length/newlines before the stateless pre-check and AST parsing so thousands of wiki links cannot make mdast bracket parsing quadratic; raw source mapping still scans the original markdown. There is no hand-written CommonMark fence/indent state machine in the pre-check; fenced and indented code/comment content is exempt from deferred delimiter-run checks, so valid code-heavy documents (55KB fenced HTML with 5001 divs, 1667 fences, 129-space code lines, fenced/indented 65-`>` lines, >20,000 brackets in code, 10k `<`/20k brackets in comments) pass, while 8KB repeated delimiter patterns, 100k `[`/`- `/`> `/`*` patterns, 50k-line strings and 40k/50k nested `<div>` opens reject quickly. Later AST parsing (guarded try/catch) rejects >64 nested list/blockquote containers, >50,000 AST nodes and >64 nested raw HTML wrappers with structured `invalid_markdown`. Inline raw `<pre>`/`<script>`/`<style>`/`<textarea>` spans are protected so MDX/Card tags inside never render; fenced/indented/inline code, HTML comments and escaped tags are protected by AST ranges so placeholders never enter code/pre and valid code/comment documents are not misrendered. The production marked renderer remains the HTML source but every render path catches RangeError/parse failures and returns an escaped `markdown-error` fallback plus optional `complexityError`/`error` (remote preview returns a structured result instead of 500), and validation maps the same failure to `invalid_markdown`. MDX tag scanning is quote-aware linear with a 64-level nesting cap and 20,000-tag cap that count only allowed MDX component names (unknown/uppercase non-MDX tags such as `<BR>`, `Array<T>`, `<Widget>` do not accumulate MDX nesting); long attributes are not lookahead-capped. Wiki rewrite/extraction uses a linear index-based scanner (`[[`/`]]`, no unbounded regex rescans) with linear code masking and mapped code ranges. Source-line mapping uses a precomputed newline-offset array with binary search (no per-anchor rescans), a raw cursor-based wiki scanner (supporting labels across emphasis/strong nodes such as `[[missing|**Bold**]]`, formatted labels and entity-encoded newlines without shifting source lines), a streaming `htmlparser2` anchor parser over AST HTML nodes (exact `a`/`Card` tag names; lowercase raw `<card>` is not a candidate, `data-href`/`xlink:href` and attribute text are ignored), first-wins reference definitions mapped to their definition start line, and inline links/images/linked images (standalone images ignored); script/style/textarea/pre/div shadows, unused definitions and code/comments never become candidates. Destination normalization handles Markdown backslash escapes (`\/`, `\%`, `\?`), full named/numeric HTML entities (`&copy;`, `&mdash;`, `&amp;`, `&#...;`), percent-encoding and angle-bracket destinations; multiline HTML/Card tags, tables, wiki links and frontmatter offsets map to source lines, midline backtick fences do not hide later links, and unmatched rendered links omit the line (`null`/undefined, never a fallback line 1). Duplicate normalized manifest candidate paths are deduped before ambiguity detection. The MDX renderer budget processes at most 2,000 scanned component tags (same as production); >2,000 sibling components follow renderer budget behavior and are not rejected by validation unless renderer/component caps are exceeded; any parser/stack error is returned as `invalid_markdown` instead of throwing. Reference definitions (including blockquote/list), HTML anchors, manifest navigation/openapi.page references and inline object/string OpenAPI content are validated consistently. `docs:check` CLI remains deterministic text/JSON with non-zero exit on errors.

### Reader Assistant (RAG) & Docs Analytics (Phase 6B)
- **Local-first / BYOK providers** - Optional server-only OpenAI-compatible endpoints (`EMBEDDING_*`, `READER_CHAT_*`, `READER_RAG_ENABLED`) work with local Ollama/llama.cpp or cloud BYOK; no secrets are ever exposed to client bundles or logs. Provider calls enforce timeouts, response byte caps, finite-vector validation, and fixed `doc_chunks.embedding` dimension checks (1536); missing configuration or upstream failures degrade gracefully to `status: "unavailable"` with handoff still available.
- **Heading-aware indexing** - Public indexing only reads exposed `public` + published + non-excluded pages (same policy as public docs), splits Markdown by headings with renderer-compatible anchors, heading paths, bounded overlapping chunks, and content hashes. `doc_chunks` stores workspace/visibility/page/anchor/heading/hash/embedding; full reindex (`pnpm docs:reindex`, CLI `scripts/reindex-docs.ts`) and `--page` incremental reindex are idempotent, replace each changed page atomically, prune stale chunks, and never mutate/delete the previous index when embedding fails. Protected remote `reindexDocsCommand` requires `workspaces:manage`.
- **Reader Assistant ask + citations** - Public `POST /w/<workspace>/_api/reader/ask` (rate-limited, body size capped, question length capped, uniform `404` for invalid workspace) embeds the question, retrieves HNSW cosine matches with hard SQL predicates on `workspace_id`, `visibility='public'`, and public+published pages, then revalidates results against the current manifest exposure policy. Only retrieved public chunks are sent to the chat model; context is wrapped as untrusted data with explicit prompt-injection defenses, and citations are generated server-side as `{title, url, anchor}` deep links. Low relevance, missing context, or model-declared uncertainty (`INSUFFICIENT_CONTEXT`) returns `unanswered: true` and `handoffAvailable: true` instead of fabricating an answer.
- **Handoff/escalation** - Public `POST /w/<workspace>/_api/reader/handoff` validates and records workspace-scoped escalations (`reader_escalations`: question, optional page path/url/contact, status, created time) without storing IP addresses or secrets; rate-limited and validated, visible to admins in Docs Analytics. The public docs UI includes a theme-aware, accessible `ReaderAssistant.svelte` widget with loading/error/answered/unanswered/unavailable states, clickable citations, and the handoff/ticket action.
- **Docs analytics admin** - New `docs_events` table records successful Copy as Markdown actions (from `PageActions.svelte`, protected remote, rate-limited) and MCP tool calls (tool name, success, duration only — never arguments/secrets/tokens). Zero-result searches reuse normalized `search_analytics` queries. `/_analytics` (page load + remotes guarded by `workspaces:manage`, linked from Admin Settings and Command Palette) shows Top Zero-Result Queries, Copy Markdown totals/top pages, MCP tool call/error counts, and Reader handoffs, strictly isolated by `workspace_id`.

### Native MCP Server for AI Agents (`/_mcp` & `/_tokens`)
- **Streamable HTTP JSON-RPC 2.0 MCP Server** (`2025-03-26`) - Supports `initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, and `prompts/get`.
- **Agent navigation tools** - `search_docs`, `get_page_by_slug`, `list_nav_tree`, `list_api_endpoints` in addition to page/comment/approval/note/Kanban tools; every tool enforces the token workspace, visibility, and live RBAC page rules.
- **Expiring, Scoped Personal Access Tokens (`wkb_...`)** - Configurable expiration, workspace scoping, and granular scopes. Plaintext is shown once; only SHA-256 hashes are persisted in `mcp_tokens`.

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
├── routes/                    # Wiki views, /_ system views, /_mcp, /_api, /llms.txt, /skill.md & raw .md endpoints
drizzle/                       # Drizzle SQL migrations (0000 → 0004) and snapshots
scripts/
├── start.mjs                  # Production runner
├── smoke-test.mjs             # Repeatable HTTP/service smoke test against lolobase_test
├── seed-demo-docs.ts          # Seed a bilingual public demo workspace from docs/ (`pnpm demo:seed`)
├── migrate-surreal-to-pg.ts   # Rerunnable JSON backup migration → PostgreSQL
├── deploy-proxmox.ps1         # Rolling Proxmox deploy orchestrator with rollback
├── remote-install.sh          # Remote install/update, root-owned script checks, env & service
├── provision-app-host.sh      # OS user wiki, Node >=22.15, pnpm, directories bootstrap
└── provision-postgres.sh      # PostgreSQL + pgvector + DB/role/extensions + backups
infra/terraform/               # Declarative Proxmox LXC, firewall, app/PostgreSQL provisioning
docs/                          # Product docs (English + zh-TW), docs.json manifest & demo fixture
docs/smoke-test.md             # Automated/manual smoke-test checklist & evidence
```

---

## Quick Start

### Prerequisites
- **Node.js 22.15+** (required for `--experimental-strip-types` + `module.registerHooks` CLI tools)
- **pnpm 10+**
- **PostgreSQL 15+** (tested with PostgreSQL 17) with extensions `pgcrypto`, `pg_trgm`, and `vector` (pgvector; **0.5.0+** is required for the HNSW index, tested with 1.0.0). The Docker Compose stack uses the single standard `pgvector/pgvector:pg16` image; public hybrid search needs no PGroonga or pg_bigm.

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
pnpm benchmark:search # Env-gated 1,000-page public search benchmark (p95 + EXPLAIN index checks)
pnpm docs:check      # Validate docs/ links, frontmatter, docs.json manifest and OpenAPI specs
pnpm docs:reindex    # Reindex public docs into doc_chunks with the configured embedding provider
pnpm demo:seed       # Seed a public demo workspace from docs/ (English + zh-TW, manifest, MCP-ready)
pnpm github:sync-reset --repo owner/name --branch main --reset  # Operator-only manual sync-state reset (same-SHA resync/force-rewind)
pnpm smoke           # Repeatable smoke test (temp dev server + lolobase_test, resets DB after)
pnpm check           # svelte-kit sync + svelte-check type checking
pnpm exec drizzle-kit check  # Validate migration snapshots
pnpm build           # Build production Node.js bundle (@sveltejs/adapter-node)
pnpm start           # Run production server locally (scripts/start.mjs)
pnpm deploy:proxmox  # CI gate, build, rolling deploy with health-check rollback
pnpm infra:plan      # Preview Terraform Proxmox LXC changes
pnpm infra:apply     # Apply Terraform Proxmox LXC changes
```

### Testing

PostgreSQL-backed tests use the database in `DATABASE_URL` and reset **only** databases whose name contains `test` (for example `lolobase_test`). Never point test runs at `lolobase_dev` or production.

```bash
# .env (gitignored): DATABASE_URL=postgres://lolobase:...@127.0.0.1:5432/lolobase_test
pnpm test
```

The suite covers domain logic, security, repository CRUD/workspace isolation, transactions/rebalance, search ranking/analytics, MCP tokens, migration safety, and infrastructure script invariants. See [`docs/smoke-test.md`](docs/smoke-test.md) for the automated smoke command (`pnpm smoke`) and remaining manual/browser checklist items.

The public-search benchmark is env-gated so normal runs stay fast. It seeds 1,000 public pages / 2,000 chunks into the test database, verifies the FTS, trigram, CJK bigram, and pgvector HNSW recall indexes with `EXPLAIN ANALYZE`, and measures p95 latency for zh-TW/en/mixed queries in 2-way lexical and 3-way vector modes (target `< 300 ms`):

```bash
LOLOBASE_SEARCH_BENCHMARK=1 pnpm benchmark:search
```

---

## Self-Hosting with Docker Compose (Clean VM)

One-command self-hosting with PostgreSQL 16 + pgvector, automatic database extension creation (`pgcrypto`, `pg_trgm`, `vector`), Drizzle migrations, and non-root container health checks.

### Prerequisites
- **Docker Engine 24+** with **Docker Compose v2.20+** (`docker compose version`) — Linux VM recommended (2 GB RAM minimum for build + runtime).
- **git**
- Free host port **3000** (or set `LOLOBASE_PORT`), plus free **5432** on `127.0.0.1` for PostgreSQL if you enable its host port (set `POSTGRES_PORT=5433` in `.env` if host port 5432 is already taken — containers always talk to `postgres:5432` internally regardless).

### Clean VM quickstart

```bash
git clone https://github.com/mantou-fw/Lolobase.git
cd Lolobase
cp .env.example .env

# 1. Set fresh URL-safe DB passwords and secrets (hex avoids URL-encoding issues in connection URLs):
for VAR in POSTGRES_PASSWORD APP_DB_PASSWORD AUTH_DB_PASSWORD BETTER_AUTH_SECRET WIKI_SESSION_SECRET; do
  sed -i "s|^${VAR}=.*|${VAR}=$(openssl rand -hex 32)|" .env
done
# (Or edit .env by hand. Compose supplies dev-only defaults when unset/empty — never use defaults on a shared/public host.)

# 2. Build and start PostgreSQL + Lolobase (detached):
docker compose up -d --build

# 3. Wait until services show "(healthy)" (first start initializes pgdata and runs extensions):
docker compose ps

# 4. Check the public readiness/health endpoint (200 {"status":"ok"} once DB is bootstrapped):
curl -fsS http://localhost:3000/_health
```

`/_health` is a real readiness check: it runs/awaits `bootstrapDb()` (ensures `pgcrypto`/`pg_trgm`/`vector`, applies `drizzle/` migrations, seeds default workspace/roles idempotently) and checks `SELECT 1`, returning `503 {"status":"degraded"}` (`Cache-Control: no-store`) until the database is ready and `200 {"status":"ok"}` once ready. The first probe on a brand-new database can take a few seconds while migrations run; because Docker/Compose healthchecks poll `/_health`, a `(healthy)` status means migrations and seed have already completed. Later probes are fast (bootstrap is memoized and only re-runs after a failure). If `bootstrapDb()` cannot finish within the probe's bounded timeout (~3.5s), that probe returns `503` and a later probe retries.

Open **http://localhost:3000** — the **first account you create becomes the Administrator**.

**Database role architecture** (least privilege + RLS): Compose sets three separate PostgreSQL connections on `postgres:5432` (local-dev URLs in `.env` are overridden):
- `MIGRATION_DATABASE_URL` (`POSTGRES_USER`/`POSTGRES_PASSWORD`, default admin `lolobase`): used **only** by `bootstrapDb()` for extensions, Drizzle migrations, seed, and role grants/policies (in-process on startup, memoized). Never used for tenant queries.
- `DATABASE_URL` (`APP_DB_USER`/`APP_DB_PASSWORD`, default `lolobase_app`): non-superuser, `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE` runtime role. Owns **0 tables**, is subject to PostgreSQL RLS, has no `TRUNCATE` on `events`, and cannot write auth credential/session tables.
- `BETTER_AUTH_DATABASE_URL` (`AUTH_DB_USER`/`AUTH_DB_PASSWORD`, default `lolobase_auth`): dedicated non-superuser role for the Better Auth pool. It can read/write Better Auth tables (`user`/`users`, `account`, `session`, `organization`/`organizations`, etc.) and is denied on business tables such as `pages`.

`docker/postgres/init.sql` (extensions) and `docker/postgres/init.sh` (roles, mounted as `/docker-entrypoint-initdb.d/20-roles.sh`, mode `100755`, idempotent create/alter with `psql` variable quoting and `%I` identifier formatting) run **only on an empty `pgdata` volume**. `bootstrapDb()` then applies migrations, seed, grants, and role-targeted RLS policies on bootstrap. Postgres image is pinned by immutable manifest-list digest (`pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30`, AMB-7) in Compose and CI.

**`BODY_SIZE_LIMIT`**: defaults to **`20M`** in `scripts/start.mjs`, `Dockerfile`, and Compose (`.env.example` also sets `BODY_SIZE_LIMIT=20M`). Without this, adapter-node's `512K` default would reject normal uploads (`>512 KB`); `20M` accommodates the 15 MB asset cap plus multipart overhead.

### Optional profiles (E17 S3 / E18 Redis)
By default **only** `postgres` and `lolobase` start (`minio`, `minio-init`, and `redis` stay off). To enable S3 uploads via MinIO and/or Redis L2 caching, edit `.env` and start with the matching profiles:

```dotenv
# .env — enable MinIO (s3 profile):
ASSET_STORAGE_DRIVER=s3
S3_ENDPOINT=http://minio:9000
S3_BUCKET=lolobase-assets
S3_ACCESS_KEY_ID=lolobase            # must match MINIO_ROOT_USER below
S3_SECRET_ACCESS_KEY=change-me-minio-password  # must match MINIO_ROOT_PASSWORD below
S3_FORCE_PATH_STYLE=true             # required for http://minio:9000 path-style URLs

# .env — enable Redis L2 cache (redis profile; degrades gracefully to L1 if Redis is down):
REDIS_URL=redis://redis:6379
```

Then run:

```bash
docker compose --profile s3 --profile redis up -d
# Or individually: docker compose --profile s3 up -d   |   docker compose --profile redis up -d
```

- **MinIO-compatible S3** (`s3` profile): S3 API on `http://127.0.0.1:${MINIO_API_PORT:-9000}`, web console on `http://127.0.0.1:${MINIO_CONSOLE_PORT:-9001}` (`MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` from `.env`). The opt-in one-shot **`minio-init`** service (same `pgsty/minio` image's bundled `mc`, `restart: "no"`, `depends_on` minio healthy) idempotently creates the **private** `${S3_BUCKET:-lolobase-assets}` bucket automatically and exits — no manual bucket creation or extra image pull. App containers reach MinIO at `http://minio:9000` (presigned URLs point at `S3_ENDPOINT` host — use a browser-reachable endpoint or reverse proxy if browser-side direct PUT is enabled; server-side uploads/fallback work over the compose network). Note: upstream retired official `minio/minio` community Docker Hub images; `pgsty/minio` (Silo) is CLI/env/S3-compatible and licensed under **AGPL-3.0** (like upstream MinIO) — optional and off by default, so it does not affect the MIT Lolobase application image.
- **Redis** (`redis` profile): app uses `REDIS_URL` (or `CACHE_REDIS_URL`) to reach `redis://redis:6379` inside Compose; `127.0.0.1:${REDIS_PORT:-6379}` host port is published on loopback only for local debugging. L1 cache continues working if Redis is unavailable.
- When running `logs`, `stop`, `down`, or `ps` on a stack started with profiles, pass the same `--profile s3 --profile redis` flags so Compose manages those services too.

### Logs, stop, and upgrade

```bash
docker compose logs -f --tail=200 lolobase postgres   # follow logs
docker compose stop                                   # stop containers, keep data volumes
docker compose start                                  # start stopped containers again
docker compose down                                   # stop and remove containers/network (keeps volumes)

# Upgrade to the latest code (back up the database first — see below):
git pull && docker compose up -d --build
```

**Upgrading from an older volume created before role separation** (or after changing `APP_DB_PASSWORD`/`AUTH_DB_PASSWORD` in `.env`): `init.sh` (`20-roles.sh`) only runs automatically on an empty `pgdata`, and `bootstrapDb()` self-creates the auth role but expects the runtime app role (`APP_DB_USER`) to already exist (otherwise bootstrap fails with `role "..." does not exist`). Re-run the idempotent role script once against the running PostgreSQL container, then restart the app:

```bash
docker compose exec -T postgres sh /docker-entrypoint-initdb.d/20-roles.sh
docker compose restart lolobase
```

Rollback to a previous commit (`git checkout <previous-sha>`) and rerun `docker compose up -d --build`; pair with a pre-upgrade database backup if a migration is not backward-compatible. Downtime during rebuild/restart is expected (rolling zero-downtime deploy is not provided by single-instance Compose).

### Backup and restore

Back up PostgreSQL in custom format (`pg_dump -Fc`) and, if you upload files, the assets volume:

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > lolobase-$(date +%Y%m%d-%H%M%S).dump
docker compose exec -T lolobase tar -C /data/assets -czf - . > lolobase-assets-$(date +%Y%m%d-%H%M%S).tgz
```

Restore into a running PostgreSQL container (restores into `POSTGRES_DB`, replacing matching objects; for full disaster recovery restore onto a fresh `pgdata` volume):

```bash
docker compose stop lolobase
cat lolobase-YYYYMMDD-HHMMSS.dump | docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --exit-on-error'
docker compose up -d lolobase
curl -fsS http://localhost:3000/_health
```

Copy `.dump` / `.tgz` backups **off the VM** on a regular schedule — named volumes on the same VM are not an off-host backup.

### Data reset (destructive warning)

`init.sql` (extensions) and `init.sh` (`docker/postgres/init.sh`, roles) run automatically **only** when the `pgdata` volume is empty. To wipe **all** database data, uploaded assets, and cached seed state permanently:

```bash
# WARNING: deletes pgdata (entire database) and lolobase_data (all uploaded files) irreversibly!
docker compose down -v
```

### Security notes for Compose deployments
- **Never commit `.env`** (already gitignored) and **never use dev defaults on shared/public hosts**. Rotate all of these before shared/prod: `POSTGRES_PASSWORD` (admin/migration), `APP_DB_PASSWORD` (runtime app role), `AUTH_DB_PASSWORD` (auth role), `BETTER_AUTH_SECRET`, `WIKI_SESSION_SECRET`, and `MINIO_ROOT_PASSWORD` (min 8 chars, if `s3` profile used). Use `openssl rand -hex 32` — hex is URL-safe inside connection URLs. Compose supplies non-empty dev-only placeholders for `BETTER_AUTH_SECRET` and `WIKI_SESSION_SECRET` when empty/unset so local sessions persist across restarts and instances, but they are public strings in the repo and must be replaced for real deployments. After changing `APP_DB_PASSWORD`/`AUTH_DB_PASSWORD` on an existing volume, run `docker compose exec -T postgres sh /docker-entrypoint-initdb.d/20-roles.sh` and `docker compose restart lolobase` (see upgrade note above).
- **Port exposure**: PostgreSQL (`5432`), MinIO (`9000`/`9001`), and Redis (`6379`) are published on **`127.0.0.1` only** — keep it that way. The app port `${LOLOBASE_PORT:-3000}:3000` listens on all interfaces; restrict it to `"127.0.0.1:${LOLOBASE_PORT:-3000}:3000"` in `docker-compose.yml` if you terminate TLS in a local reverse proxy, and set `ORIGIN` and `PUBLIC_SITE_URL` (plus `BETTER_AUTH_URL` or `BETTER_AUTH_TRUSTED_ORIGINS`) in `.env` to your `https://` public URL (otherwise SvelteKit / Better Auth origin and CSRF checks reject form posts). If you change `LOLOBASE_PORT` away from 3000 on localhost, set `ORIGIN`, `PUBLIC_SITE_URL`, and `BETTER_AUTH_URL` to `http://localhost:<port>` (or add your origin to `BETTER_AUTH_TRUSTED_ORIGINS`) because Better Auth's built-in trusted origins only include `localhost:3000` and `127.0.0.1:3000` by default.
- **Image digest pin (AMB-7)**: `postgres` is pinned to `pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30` in both `docker-compose.yml` and `.github/workflows/ci.yml` so rebuilds do not silently pull a moving `pg16` tag. Review and update the digest deliberately when upgrading PostgreSQL 16 minor/pgvector versions.
- **Compose env vs local dev `.env`**: Compose overrides `DATABASE_URL`, `MIGRATION_DATABASE_URL`, and `BETTER_AUTH_DATABASE_URL` (built from `APP_DB_*`, `POSTGRES_*`, `AUTH_DB_*` pointing at `postgres:5432`) and `WIKI_ASSETS_DIR` (`/data/assets`, backed by the `lolobase_data` named volume), so your host-local URLs in `.env` cannot point containers at `localhost`. Other app variables (`PG_*`, `BETTER_AUTH_*` settings/secrets, `ASSET_*`/`S3_*`, `REDIS_URL`/`CACHE_REDIS_URL`, `JOBS_*`/`PG_BOSS_*`, `MCP_*`, `BODY_SIZE_LIMIT`, `WIKI_KROKI_URL`, `GITHUB_*`, `EMBEDDING_*`, `READER_*`, `OPENAPI_ALLOWED_BASE_URLS`, `PUBLIC_SITE_URL`) pass through from `.env`. If a value contains a literal `$`, write it as `$$` in `.env` so Compose interpolation does not expand it.
- **Direct `docker run` (without Compose)**: the image defaults `ORIGIN` to `http://localhost:3000` and `BODY_SIZE_LIMIT` to `20M` (Compose defaults `ORIGIN` via `${ORIGIN:-http://localhost:3000}`). For any real hostname or reverse proxy — whether via Compose `.env` or `docker run -e` — override `ORIGIN` and `PUBLIC_SITE_URL` (and `BETTER_AUTH_URL` if needed) with your public URL, and pass the three DB URLs (`MIGRATION_DATABASE_URL` admin, `DATABASE_URL` non-superuser app role, `BETTER_AUTH_DATABASE_URL` auth role).

---

## Environment Variables

All variables below are **server-only** (declared in `src/env.ts` → `$app/env/private` or read from server-side `process.env`) and never bundled into `build/client`. See [`.env.example`](.env.example):

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://lolobase_app:lolobase_app@localhost:5432/lolobase` (`.env.example`) | Non-superuser runtime app role used by `pg` + Drizzle for tenant queries (Compose overrides to `postgres:5432` via `APP_DB_*`) |
| `MIGRATION_DATABASE_URL` | `postgres://lolobase:lolobase@localhost:5432/lolobase` (`.env.example`; falls back to `DATABASE_URL` if unset) | Admin/owner connection used **only** by `bootstrapDb()` for migrations, seed, role creation/grants, and RLS policy setup (Compose builds from `POSTGRES_*`) |
| `BETTER_AUTH_DATABASE_URL` | *(empty; falls back to derived `<runtime>_auth` or `DATABASE_URL`)* | Optional dedicated Better Auth pool role/URL (Compose builds from `AUTH_DB_*`; app role loses write access to auth secrets when separated) |
| `BETTER_AUTH_URL` / `BETTER_AUTH_SECRET` | `http://127.0.0.1:3000` (`.env.example`) / *(empty → `WIKI_SESSION_SECRET`)* | Better Auth base URL and signing secret (SHA-256 derived). Compose defaults `BETTER_AUTH_URL` to `ORIGIN` (`http://localhost:3000`) and supplies a non-empty dev-only secret when empty |
| `BETTER_AUTH_TRUSTED_ORIGINS` / `BETTER_AUTH_MEMBERSHIP_LIMIT` | *(empty; adds `localhost:3000` & `127.0.0.1:3000`)* / `1000` | Extra comma-separated trusted origins for Better Auth / max members per organization |
| `BODY_SIZE_LIMIT` | `20M` | HTTP body stream cap (`scripts/start.mjs`, `Dockerfile`, Compose, `.env.example`); prevents adapter-node `512K` default from blocking uploads |
| `JOBS_WORKER_ENABLED` / `PG_BOSS_DATABASE_URL` / `PG_BOSS_SCHEMA` | `true` / *(empty → `DATABASE_URL`)* / `pgboss` | `pg-boss` worker toggle, optional dedicated queue DB URL (defaults to app role, which bootstrap grants `CREATE ON DATABASE` for schema creation), and schema name |
| `ASSET_STORAGE_DRIVER` | `local` | Asset ObjectStore driver: `local` (volume-backed disk) or `s3` (S3/R2/MinIO) |
| `S3_BUCKET` / `S3_ENDPOINT` / `S3_REGION` | `*(empty)*` (Compose default `lolobase-assets`) / *(empty)* / `us-east-1` | S3 bucket, endpoint URL (e.g. `http://minio:9000` for Compose MinIO), and region |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | *(empty)* | S3 credentials (for Compose MinIO set equal to `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`) |
| `S3_FORCE_PATH_STYLE` / `S3_PRESIGN_PUT_TTL_SECONDS` / `S3_PRESIGN_GET_TTL_SECONDS` | `false` / `300` / `60` | Path-style URLs (`true` recommended for MinIO) and presigned URL TTLs in seconds |
| `ASSET_CDN_ORIGIN` | *(empty)* | Optional CDN origin allowed in docs CSP when S3 driver is active |
| `REDIS_URL` / `CACHE_REDIS_URL` | *(empty)* | Redis L2 cache URL (e.g. `redis://redis:6379` for `redis` profile); `REDIS_URL` wins if both set; Redis outage degrades to L1 |
| `PUBLIC_DOCS_CDN_MAX_AGE` / `APP_BUILD_ID` | *(empty)* / `dev` | Optional CDN `s-maxage` (off by default) and ETag build identifier |
| `MCP_MAX_BODY_BYTES` / `MCP_MAX_BATCH_ITEMS` / `MCP_MAX_BATCH_CONCURRENCY` | `1048576` / `20` / `4` | MCP body size cap, max JSON-RPC batch items, and concurrent DB ops per batch |
| `MCP_TOKEN_RATE_LIMIT_PER_MIN` / `MCP_IP_RATE_LIMIT_PER_MIN` | `120` / `60` | MCP per-token and per-IP rate limits (shared by `/_mcp` and the anonymous `/w/{ws}/mcp`) |
| `SEARCH_RATE_LIMIT_ANON_PER_MIN` / `SEARCH_RATE_LIMIT_USER_PER_MIN` | `60` / `120` | Public hybrid search rate limits (hashed-IP bucket / authenticated user) |
| `SEARCH_MAX_QUERY_CHARS` / `SEARCH_DEFAULT_LIMIT` / `SEARCH_MAX_LIMIT` / `SEARCH_CACHE_TTL_MS` | `256` / `20` / `50` / `45000` | Search query cap, default/max result limit, and shared CacheStore TTL (clamped 30–60s) |
| `COPY_MARKDOWN_RATE_LIMIT_PER_MIN` / `COPY_MARKDOWN_MAX_BODY_BYTES` | `30` / `4096` | Copy-page tracking rate limit (hashed-IP bucket) and request body cap |
| `PG_POOL_MAX` | `10` | Maximum connections in the `pg` pool |
| `PG_SSL_MODE` | `disable` | PostgreSQL TLS mode: `disable`, `prefer`, `require`, `verify-full`. Use `require`/`verify-full` for remote databases; provisioning preserves an existing value. |
| `PGVECTOR_ENABLED` | `true` | Enable pgvector embeddings/vector indexes (requires `vector` extension) |
| `WIKI_ASSETS_DIR` | `./data/assets` | Local directory for uploaded files & images |
| `WIKI_SESSION_SECRET` | *(auto-generated if empty)* | HMAC secret for passphrase session cookies |
| `WIKI_ADMIN_PASSPHRASE` | *(empty / disabled)* | Optional additional edit-lock passphrase |
| `WIKI_KROKI_URL` | `https://kroki.io` | Server-only Kroki / PlantUML rendering endpoint |
| `HOST` / `PORT` / `ORIGIN` | `127.0.0.1` / `3000` / `http://$HOST:$PORT` | Production Node server bind & SvelteKit origin |
| `PUBLIC_SITE_URL` | *(empty; falls back to `ORIGIN` or `http://localhost:3000`)* | Public origin used for sitemap, canonical, OpenGraph/Twitter URLs |
| `OPENAPI_ALLOWED_BASE_URLS` | *(empty)* | Operator-only comma-separated http(s) base URL allowlist for optional OpenAPI Try-it-out server-side proxy (workspace manifests can only narrow, never expand; empty disables Try-it-out) |
| `GITHUB_WEBHOOK_SECRET` | *(empty; webhook fails closed)* | HMAC-SHA256 secret verifying `X-Hub-Signature-256` on `/_api/webhooks/github` |
| `GITHUB_SYNC_TOKEN` | *(empty)* | Optional GitHub token for Contents API reads during push/PR sync |
| `GITHUB_API_URL` | `https://api.github.com` | GitHub API base URL (GitHub Enterprise or tests) |
| `GITHUB_SYNC_REPOS_JSON` | *(empty; all repos use default workspace)* | JSON map of `full_name` to `{ workspaceSlug?, branches?, docsRoot? }`; when set acts as an allowlist |
| `GITHUB_SYNC_WORKSPACE_SLUG` | `default` | Default workspace slug for synced repositories when a mapping omits `workspaceSlug` |
| `EMBEDDING_API_URL` | *(empty)* | OpenAI-compatible embeddings endpoint for Reader indexing/ask (empty disables embeddings) |
| `EMBEDDING_API_KEY` | *(empty)* | Optional bearer key for the embeddings endpoint (local servers may omit) |
| `EMBEDDING_MODEL` | *(empty)* | Embedding model name sent to the embeddings endpoint |
| `EMBEDDING_DIMENSIONS` | `1536` | Expected embedding dimensions; must match `doc_chunks.embedding vector(1536)` |
| `READER_CHAT_API_URL` | *(empty)* | OpenAI-compatible chat completions endpoint for Reader Assistant |
| `READER_CHAT_API_KEY` | *(empty)* | Optional bearer key for the chat completions endpoint |
| `READER_CHAT_MODEL` | *(empty)* | Chat model name used by Reader Assistant |
| `READER_MAX_QUESTION_CHARS` | `1000` | Maximum question length for Reader ask and handoff endpoints |
| `READER_RAG_ENABLED` | `false` | Enable the public Reader Assistant (requires both provider URL/model pairs) |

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

**MCP tools:** read tools `get_agent_guide`, `list_pages`, `search_pages`, `get_page`, `search_docs`, `get_page_by_slug`, `list_nav_tree`, `list_api_endpoints`, `list_tags`, `get_knowledge_graph`, `get_page_comments`, `list_notes`, `get_note`, `list_kanban_boards`, `get_kanban_board`; write tools `create_page`, `update_page`, `add_comment`, `submit_edit_proposal`, `create_note`, `update_note`, `delete_note`, `create_kanban_task`, `update_kanban_task`, `move_kanban_task`, `delete_kanban_task`.

**Agent-ready public docs (no token needed):**

```bash
curl -s http://127.0.0.1:5173/llms.txt
curl -s "http://127.0.0.1:5173/llms-full.txt?workspace=default"
curl -s http://127.0.0.1:5173/skill.md
curl -s http://127.0.0.1:5173/w/default/<page/path>.md
```

These endpoints only expose `visibility=public` pages in one workspace (`?workspace=<slug>` supported, defaulting safely to `default`); private, workspace-only, cross-workspace, or missing raw `.md` pages return `404`.

**Anonymous public MCP (no token):** every public workspace also exposes a read-only MCP endpoint at `/w/<workspace>/mcp` with `search_docs`, `get_page`, `list_nav`, `list_nav_tree` and `list_api_endpoints` (no write tools; `DELETE` → `405`; `no-store` responses):

```bash
claude mcp add --transport http lolobase-docs http://127.0.0.1:5173/w/default/mcp
```

---


### Public Docs Mode & `docs.json`

Public docs pages live at `/w/<workspace>/<path>` and raw Markdown at `/w/<workspace>/<path>.md`. A strict workspace manifest can be imported/exported with the `importDocsManifestCommand` / `exportDocsManifest` remote functions (requires `workspaces:manage`); unknown fields, duplicate keys, invalid version entries, redirect loops and unsafe URLs are rejected. Redirects only fire when both the requested source and the destination are public, published, non-excluded pages; invalid redirect destinations return `404`. Public docs asset references (root-relative, simple `./`/`../` relative, or same-origin absolute URLs, including snippet-expanded/entity/percent-encoded forms and query/hash suffixes) are rewritten to `/w/<workspace>/_assets/<uuid>` and served anonymously only when the asset is referenced by genuinely rendered `<img src>`/`<a href>` output of an exposed public page or by manifest branding `logo`/`favicon` (absolute same-origin branding URLs are rewritten using the request origin when `PUBLIC_SITE_URL` is unset); unreferenced/private/inert-attribute/wrong-workspace assets return `404`, while internal `/_api/assets/<id>` stays authenticated. Public asset reference detection is cached per workspace/page with TTL + revision invalidation (bounded LRU/bytes), and the anonymous asset route enforces a per-client rate limit. Non-object stored JSONB manifests (`null`, arrays, strings, numbers, booleans) fail closed like invalid manifests. Anonymous Kroki rendering at `/_api/diagrams/kroki/<type>/<payload>` is rate/size/concurrency-limited with a bounded byte-budget LRU response cache (normalized aliases, expired-entry pruning) and returns sanitized SVG with sandbox CSP. OpenAPI Try-it-out is an optional API at `POST /_api/openapi/try` that is disabled unless `tryItOut: true` is set and the operator `OPENAPI_ALLOWED_BASE_URLS` env allowlist is configured; manifest `allowedBaseUrls: []` uses the full operator allowlist while a non-empty list narrows it. No public docs UI form is rendered by default, only code examples. See `docs/smoke-test.md` for the Phase 5 smoke checklist.

---

## Self-Hosting on Proxmox (Terraform + Rolling Deploy)

Declarative Proxmox LXC infrastructure (using `bpg/proxmox`), host/PostgreSQL provisioning, firewall rules, and a rolling deployment script with automatic rollback are included:

1. See [`infra/terraform/README.md`](infra/terraform/README.md) for prerequisites and run `terraform init`, `terraform validate`, `terraform fmt -check`, and `terraform plan` **before** `apply`. Use a least-privilege Proxmox API token (not a `--privsep=0` root token), keep `proxmox_insecure = false` unless using a trusted self-signed local endpoint, and protect encrypted storage (`ct_datastore_encrypted` / `enforce_encrypted_storage`).
2. A fresh LXC is bootstrapped by `scripts/provision-app-host.sh` (creates the `wiki` user/group, Node.js >=22.15 matching `package.json` engines, `pnpm@10`, and directories). `scripts/provision-postgres.sh` installs PostgreSQL + pgvector, ensures the database/role/extensions, writes `DATABASE_URL`/`PG_*` into `/etc/wiki-kb/env` with mode 0640 (preserving an existing `PG_SSL_MODE`), and installs a root:postgres 0750 `/usr/local/bin/wiki-kb-pg-backup` cron (02:15 daily as `postgres`) using **custom-format `pg_dump -Fc`** under `/var/backups/wiki-kb` (mode 0700 directory, 0600 files), logs to `/var/log/wiki-kb-pg-backup.log`, removes partial files on failure, and keeps 14 days by default. See the README for off-host backup copy (`postgres_backup_offhost_dir`) and restore drill commands (`pg_restore`).
3. Configure `.deploy.local.json` (gitignored) with `proxmoxHost`, `ctId`, and `port`, then run `pnpm deploy:proxmox`. The pipeline runs local tests/checks, builds locally, uploads the artifact, and runs `remote-install.sh` as root. It verifies the root-owned provisioning script copy by owner/mode/hash before execution, keeps app `build/`/`scripts/` root-owned and non-writable by `wiki`, preserves `/etc/wiki-kb/env` permissions (umask 077 / 0640), avoids secrets in argv, restarts `wiki-kb.service`, checks local health on the configured port, and rolls back to the previous build/scripts/package files if the new release fails. This is a **rolling restart with brief downtime**, not zero-downtime.
4. Database backups are on the same LXC by default and are not an off-host copy. Mount an off-host directory and set `postgres_backup_offhost_dir`, or copy `/var/backups/wiki-kb` off-host, and run periodic restore drills following [`infra/terraform/README.md`](infra/terraform/README.md).

---

## Security Highlights

- Zero secrets exposed to client JS bundles (audited in build/test); deployment scripts avoid secrets in argv/history and write env files with restrictive permissions from creation.
- Root executes only root-owned, non-writable provisioning scripts verified by owner/mode/hash; app scripts/build are root-owned and not writable by the `wiki` service account.
- Asset uploads reject SVG/spoofed MIME types, sniff binary signatures server-side, and serve non-safe types with `Content-Disposition: attachment` + `CSP: default-src 'none'; sandbox` + `nosniff`. Public docs assets use the workspace-scoped anonymous route only when referenced by rendered output of an exposed public page or by manifest branding assets (with cached/invalidated reference indices and per-client rate limiting); the internal asset route remains authenticated.
- Proxmox firewall drops external PostgreSQL 5432 by default; encrypted datastore attestation/enforcement and optional TLS (`PG_SSL_MODE`) are documented in Terraform.
- Passwords are hashed with per-user scrypt salts; session tokens are stored as SHA-256 hashes with expiry and revoked on sign-out/role changes as applicable.
- MCP tokens are stored as SHA-256 hashes only, verified with timing-safe comparison, and isolated from browser session cookies.
- Rendered Markdown and diagram SVGs are sanitized server-side (`sanitize-html`) and hardened client-side with a strict SVG tag/attribute allowlist (blocks script/SMIL/foreignObject/use/image/href/src/event handlers and external CSS URLs; preserves safe Mermaid styles including `!important` declarations, scoped CSS selectors with safe `>`/attribute/`:not()`/type-qualified pseudo selectors, safe CSS `transform`/`rx`/`ry`/`max-width`, camelCase SVG/filter/marker attributes and safe `data-*` attributes, and unwraps `<a>` click labels); Excalidraw scenes validate/clamp fields with browser-safe UTF-8 byte sizing and escape SVG text; Mermaid renders SVG text labels (`htmlLabels: false`); Kroki SVG responses use the same allowlist plus CSP sandbox/nosniff/cache headers and scoped CSS; search highlights render safely without `{@html}`.
- `.gitignore` excludes local data (`/data`), `.env` files, SSH keys, `.deploy.local.json`, `*.tfvars`, and `*.tfstate*`.

---

## License

[MIT](LICENSE)
