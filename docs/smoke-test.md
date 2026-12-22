# Smoke Test Checklist

Date: 2026-12-22
Environment: Windows local PostgreSQL 17 (`127.0.0.1:5432`), `lolobase_test` for automated smoke, temporary `pnpm dev` server managed by the script.

## Automated Smoke Command (Repeatable)

Run from the repository root:

```powershell
pnpm smoke
```

`scripts/smoke-test.mjs`:

- Refuses to run unless `DATABASE_URL` points to a database whose name contains `test` (local `.env` supplies `lolobase_test`).
- Truncates public test tables, starts a temporary dev server on a free localhost port with a temporary `WIKI_ASSETS_DIR` and a local fake Kroki endpoint, then lets bootstrap migrate/seed the baseline.
- Uses the SvelteKit dev remote-function protocol and real HTTP endpoints; never prints or commits real credentials.
- Stops the dev server, deletes temporary upload files, and resets `lolobase_test` to the seeded baseline via `src/lib/server/db/phase1-live.spec.ts`.
- Prints a per-check PASS/FAIL summary and exits non-zero on any failure.
- Exercises the Phase 4 public agent-ready endpoints (`/llms.txt`, `/llms-full.txt?workspace=default`, `/skill.md`, `/w/default/<page>.md`) unauthenticated with cache/content-type/404-leak assertions, plus the new MCP navigation tools.
- Regression coverage in `pnpm test` includes Buffer-undefined client parsing plus built client chunk scan (clean-checkout safe), strict Excalidraw validation and XML-escaped SVG output, DOM-level SVG allowlist hardening with scoped CSS (`body`/`html`/`*`/`:root`/host selectors rejected), safe `!important`/`>`/attribute/type-qualified pseudo selectors and root scoping, safe CSS `transform`/`rx`/`ry`, real production-strict Mermaid renders (gantt/flowchart/sequence/class/state/pie) with committed strict fixture plus headless Chrome computed-style checks after hardening, server-side Kroki camelCase gradient/clip/filter/marker allowlist + CSP/rate/cache tests, rendered-output public asset reference detection (snippets, encoded URLs, inert attribute text ignored, query/hash/relative URLs, manifest branding assets), cached/invalidated asset refs + route rate-limit/render-failure fallback tests, LRU rate-limit bucket and byte-budget response cache tests, malformed HTTP(S) scheme/path traversal/non-canonical IPv4 SSRF checks (public domains such as 8.8.8.8.nip.io allowed), non-object JSONB manifest fail-closed, strict version slug validation, redirect destination validation, uniform Try-it-out 404 oracle/shared-bucket rate limiting, and translated IPv6 blocking.
- Exercises Phase 5 public Docs mode: strict `docs.json` manifest import/export, manifest navigation/versions/redirects/exclude/theming, anonymous public vs authenticated private/no-store cache headers, safe MDX components + reusable snippets, OpenAPI rendering/escaping, SEO/OG meta, `sitemap.xml`, dynamic absolute `robots.txt`, and uniform 404s.
- Exercises Phase 6A GitHub webhook HMAC rejection/acceptance (unsigned/wrong signature `401`, signed `ping` `200`, signed push for unmapped repo `202 ignored`, using a test-only secret in the temporary server env) and runs `pnpm docs:check` expecting exit `0` and `docs validation: PASS`.
- Exercises Phase 6B Reader Assistant using a fake local OpenAI-compatible provider server (no external network/real key): runs `pnpm docs:reindex --workspace default --format json` (asserts inserted chunks), verifies the public docs widget renders without leaking the provider key, asks `POST /w/default/_api/reader/ask` for an answered response with public-only citation URLs and `Cache-Control: no-store`/nosniff headers, verifies unanswered/`handoffAvailable` behavior, records `POST /w/default/_api/reader/handoff` (`201` reference id, `no-store`), checks invalid workspace `404` for both ask and handoff, and verifies wrong `Content-Type` returns `415`. After MCP calls, the same run waits for fire-and-forget analytics recording and verifies Docs Analytics via protected remotes (`recordPageCopyCommand`, `fetchAnalyticsSummary`, `fetchReaderEscalations`, idempotent `reindexDocsCommand`), then checks authenticated `/_analytics` renders and anonymous access redirects `303`. Provider config uses test-only values in the temporary dev/CLI env only.

Last local run result: **14/14 checks passed** (automated evidence below).

### Automated result matrix (actual `pnpm smoke` output)

| Check | Automated result |
| --- | --- |
| 1. Auth signup / logout / login / session cookie | PASS — anonymous `/` → `303`, signup issues `wiki_kb_auth_token` cookie, authenticated `/home` → `200`, sign-out clears cookie and `/home` → `303`, sign-in restores session and `/home` → `200`; first account receives `admin` role |
| 2. Create / edit page | PASS — `createPageCommand` creates `smoke/postgresql` v1; `updatePageCommand` updates title/content to v2; `fetchPageByPath` returns updated title |
| 3. Version history / diff | PASS — `fetchPageHistory` returns 2 versions; `fetchVersionDiff` succeeds for v1→v2 |
| 4. Kanban move (API/service level) | PASS — default board/task created via remote command, `moveKanbanTaskCommand` moves task to target column |
| 5. Asset multipart upload + download headers | PASS — PNG multipart upload → `201`; download → `200` with `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, safe `inline` disposition, byte-for-byte match; SVG upload → `400` |
| 6. Backup export | PASS — `GET /_api/backup` → `200`, `formatVersion=3`, `workspaceSlug=default`, includes smoke page, no password/secret fields |
| 6b. Agent-ready public docs endpoints | PASS - unauthenticated `/llms.txt` -> `200` with public cache headers and canonical `.md` URLs; `/llms-full.txt?workspace=default` -> `200` with public content only; `/skill.md` -> `200` `text/markdown`; public `/w/default/smoke/postgresql.md` -> `200` `text/markdown`; private/workspace-only/missing/unknown-workspace `.md` -> uniform `404` with no leaked content |
| 6c. Phase 5 public Docs mode + manifest/MDX/OpenAPI/SEO | PASS - anonymous public `/w/default/smoke/postgresql` renders manifest branding/nav/theme, canonical + OG/Twitter meta, public cache header, no internal admin links; authenticated request returns `Cache-Control: private, no-store` + `Vary: Cookie` without user identity/admin shell; manifest import/export remote commands work; MDX components + snippet render while script/`javascript:` payloads are stripped; OpenAPI page renders operation + cURL/JS/Python; public docs referenced asset rewrites to `/w/default/_assets/<uuid>` and anonymous GET returns PNG with sandbox CSP/nosniff/inline headers while unreferenced assets 404, internal asset route 401, wrong-workspace 404; anonymous Kroki SVG render returns 200 sanitized with sandbox CSP/nosniff; excluded/private/workspace/unknown pages return uniform `404`; HTML + `.md` redirects return `308` with `no-store`; `/sitemap.xml` absolute public URLs exclude private/excluded/internal; dynamic `robots.txt` disallows specific internal paths and points to absolute sitemap |
| 7. MCP token + tools/list + tools/call | PASS - `createMcpTokenCommand` issues `wkb_...`; anonymous `/_mcp` -> `401`; Bearer `tools/list` -> `200` includes `get_agent_guide`, `list_pages`, `get_page`, `search_docs`, `get_page_by_slug`, `list_nav_tree`, `list_api_endpoints`; `get_page`/`search_docs`/`get_page_by_slug`/`list_nav_tree`/`list_api_endpoints` calls return expected policy-filtered data, including manifest OpenAPI endpoints (`/smoke-pets`) and `/sitemap.xml` |
| 8. Core UI route reachability | PASS — authenticated `/`, `/home`, `/_auth?mode=signup`, `/_draw`, `/_kanban`, `/_reviews`, `/_tokens`, `/_settings` → `200` |
| 9. Final sign-out | PASS — cookie cleared and `/home` → `303` |

| 10. GitHub webhook signature + `docs:check` | PASS - unsigned/wrong-signature `POST /_api/webhooks/github` -> `401` (anonymous route not redirected), signed `ping` -> `200` `{event:"ping",status:"pong"}`, signed push for unmapped repo -> `202` `status=ignored`; `pnpm docs:check` -> exit `0` with `docs validation: PASS (1 files checked, 0 errors)` |
| 11. Phase 6B Reader Assistant RAG + handoff | PASS - fake local OpenAI-compatible provider; `pnpm docs:reindex` CLI exit `0` with chunks inserted; public page renders `Ask Docs` widget without leaking provider key; `POST /w/default/_api/reader/ask` -> `200` `answered` with `/w/default/smoke/postgresql` citation(s), `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; unanswered question -> `200` `unanswered` + `handoffAvailable: true` + empty citations; `POST /w/default/_api/reader/handoff` -> `201` reference id with `no-store`; invalid workspace `404` for ask and handoff; wrong `Content-Type` -> `415` |
| 12. Phase 6B Docs Analytics + admin view | PASS - protected `recordPageCopyCommand` recorded; `fetchAnalyticsSummary` shows copy total/top page, true zero-result/reader totals, MCP tool call counts including `get_page`, zero-result list; `fetchReaderEscalations` includes handoff reference id; admin `reindexDocsCommand` is idempotent with 0 new chunks; authenticated `/_analytics` -> `200` containing `Docs Analytics`, anonymous -> `303` |

After smoke, `lolobase_test` was reset to the seeded baseline (phase1-live spec: 3 tests passed). `lolobase_dev` was not touched.

## Remaining Manual / Browser-Only Items

Playwright is **not** installed in `package.json`, so these are explicitly manual (the smoke script lists them too):

1. **Excalidraw canvas UI and external Kroki/PlantUML rendering**: draw/drag elements in `/_draw`, import/export `.excalidraw`/SVG, and verify live external Kroki rendering over the network (service-level rendering and URL generation are covered by Vitest).
2. **Kanban real drag-and-drop UI**: drag cards across columns in `/_kanban`, verify Order/WIP badges and task detail sheet behavior (move API/service logic is covered by smoke + Vitest).
3. **Browser asset drop UX**: drag-and-drop upload in `/_assets`, verify previews/list refresh and download button UX (multipart upload/download headers are covered by smoke).
4. **External MCP client**: copy the one-time token snippet from `/_tokens` (never commit it) and connect from a real external MCP client (MCP JSON-RPC auth/tools are covered by smoke + Vitest).
5. **RBAC visual UI**: sign in as a second user in a browser, change role in `/_rbac`, and observe sidebar/page-rule filtering (service/guard/MCP policy is covered by Vitest).
6. **Reader Assistant & Analytics visual UX**: open a public docs page in a browser to verify the floating Reader Assistant panel theme/responsive layout, loading/error/unanswered/handoff states and anchor citation navigation; open `/_analytics` to verify table/card visuals and non-admin `403` behavior (API/permission/aggregation logic and SSR page access are covered by Vitest + smoke).

## Copy-Paste Acceptance Checklist

```powershell
# 0) Ensure .env has DATABASE_URL pointing to lolobase_test (never production/dev).
pnpm install
pnpm run check
pnpm exec drizzle-kit check
pnpm test
pnpm run docs:check
# Optional with an OpenAI-compatible embedding provider configured in .env:
# pnpm run docs:reindex --workspace default --format json
pnpm run build
pnpm smoke

# 1) Manual browser spot-check (optional, start server separately):
pnpm dev --port 5173
#   - Open http://127.0.0.1:5173/_auth?mode=signup
#   - Sign up, sign out, sign in, change a role in /_rbac
#   - Create/edit a page and inspect /_history/<path> diff
#   - Try /_draw canvas + import/export; optionally verify Kroki rendering with network
#   - Drag a task in /_kanban and inspect task details
#   - Upload a PNG and an SVG in /_assets (PNG accepted, SVG rejected 400)
#   - Download /_settings backup JSON
#   - Create a short-lived token in /_tokens and call /_mcp from an external client
#   - Check unauthenticated public docs: /llms.txt, /llms-full.txt?workspace=default, /skill.md, and a public page's /w/default/<path>.md; private/workspace pages must 404
#   - Open a public docs page /w/default/<path> and verify clean docs layout, canonical/OG meta, sitemap.xml, robots.txt, manifest import/export + redirects/exclude/theming
#   - Verify MDX Callout/Steps/Tabs/CardGroup/Accordion + snippet rendering, and an OpenAPI docs page (schema tables + cURL/JS/Python examples)
#   - Optional OpenAPI Try-it-out API requires operator OPENAPI_ALLOWED_BASE_URLS (manifest can only narrow) + manifest tryItOut:true; no UI form is shown by default

# 2) Credential hygiene when testing manually:
#   - Use environment variables or your password manager; never paste real tokens into docs/commits.
#   - Example environment placeholders:
#     $env:SMOKE_SESSION_TOKEN = '<paste session cookie value>'
#     $env:SMOKE_MCP_TOKEN = '<paste wkb_... token>'
#   - Use a throwaway test database/user for manual sessions and revoke tokens after testing.
```

## Infrastructure Checks (Non-Destructive Local)

```powershell
# PowerShell parser
$errors = $null; $tokens = $null
[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'scripts\deploy-proxmox.ps1'), [ref]$tokens, [ref]$errors) | Out-Null
if ($errors.Count -gt 0) { $errors | ForEach-Object { $_.Message }; exit 1 }

# Bash syntax (Git Bash on Windows)
& 'C:\Program Files\Git\bin\bash.exe' -n scripts/remote-install.sh
& 'C:\Program Files\Git\bin\bash.exe' -n scripts/provision-postgres.sh
& 'C:\Program Files\Git\bin\bash.exe' -n scripts/provision-app-host.sh

# Terraform (requires Terraform CLI; not installed on this Windows workstation at batch B time)
terraform -chdir=infra/terraform init
terraform -chdir=infra/terraform validate
terraform -chdir=infra/terraform fmt -check
terraform -chdir=infra/terraform plan
```

Terraform apply/remote deploy and live backup/restore drills are **not** run automatically; see `infra/terraform/README.md` for required validation, restore drill (`pg_restore`), off-host backup, firewall/TLS/encryption notes.
