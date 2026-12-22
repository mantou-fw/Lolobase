# Smoke Test Checklist

Date: 2026-12-22
Environment: Windows local PostgreSQL 17.12 (`127.0.0.1:5432`), `lolobase_test` for automated smoke, dev server via `pnpm dev --port 5173`.

## Automated Result Summary

- `lolobase_test` was dropped (public tables + `drizzle` schema) and rebuilt from zero via `bootstrapDb()`: **23 tables**, migrations **0000 → 0002** applied, extensions `pgcrypto` / `pg_trgm` / `vector` detected, seed baseline present.
- `lolobase_dev` was checked non-destructively via `bootstrapDb()`: **23 tables**, **3 migrations**, extensions and seed present; no reset/truncate was run against dev.
- Smoke session/MCP token was inserted only into `lolobase_test` via SQL (SHA-256 token hashes, no secrets committed).
- Static auth/session checks use `Cookie: wiki_kb_auth_token=smoke_access_token_2026` on the local dev server; MCP checks use `Authorization: Bearer wkb_smoke_test_token_2026`.

### HTTP smoke matrix (actual results)

| Request | Result |
| --- | --- |
| `GET /` anonymous | `303` redirect to auth |
| `GET /_auth?mode=signup` anonymous | `200` |
| `GET /_mcp` anonymous | `401` |
| `GET /` authenticated | `200` |
| `GET /home` authenticated | `200` |
| `GET /w/default/home` authenticated | `200` |
| `GET /_new`, `/_graph`, `/_search`, `/_history/home`, `/_draw`, `/_kanban`, `/_notes`, `/_assets`, `/_reviews`, `/_rbac`, `/_settings`, `/_tokens`, `/_workspaces`, `/_tags` authenticated | all `200` |
| `GET /_api/backup` authenticated | `200`, JSON `formatVersion=3`, `workspaceSlug=default`, `pages=5`, `versions=5`, secret scan clean |
| `POST /_mcp` with Bearer `tools/list` | `200`, 6 tools, includes `get_agent_guide` |
| `POST /_mcp` with Bearer `tools/call` `list_pages` | `200`, `isError` absent, 5 pages returned |

> **Bug found and fixed during smoke:** the old `/_approvals` route returned 404 because SvelteKit reserves the `/_app` path prefix (`/_approvals` starts with `/_app`). The route was renamed to `/_reviews`; sidebar, command palette, editor redirect, MCP guide, and README references were updated and verified `200`.

## 8 Smoke Test Items

### 1. 登入 / RBAC
- **Automated (passed):** anonymous `/` redirects to auth (`303`), `/_auth?mode=signup` renders (`200`), anonymous `/_mcp` rejects (`401`); authenticated cookie accesses `/`, `/home`, `/_rbac`, `/_tokens` (`200`); integration tests for signup/login/token verification/role assignment/path rules pass.
- **Manual pending:** browser signup/login form, logout, provisioning a real session via form, changing a user role in `/_rbac` UI and observing path-rule filtering in the browser.

### 2. 建立與編輯 Page
- **Automated (passed):** integration tests cover create/update/move/delete pages, tags, links, versions, and workspace isolation; `/_new` and `/home` return `200` on dev server.
- **Manual pending:** create and edit a page through the browser editor form, verify rich Markdown/toolbar interactions and redirects.

### 3. 版本 Diff
- **Automated (passed):** integration tests cover page version history, line diff, restore, and version numbering; `/_history/home` returns `200`.
- **Manual pending:** open `/_history/home` in browser, inspect visual diff highlighting, and click restore.

### 4. Excalidraw 畫圖與 Kroki 圖表
- **Automated (passed):** service tests cover Excalidraw scene create/update/delete, server-side SVG rendering, markdown embed recognition, Mermaid/KaTeX rendering, and Kroki URL generation; `/_draw` returns `200`.
- **Manual pending:** draw/drag elements in the Excalidraw canvas, import/export `.excalidraw`/SVG, and verify external Kroki/PlantUML rendering over the network (not automated; depends on network/Kroki availability).

### 5. Kanban 拖拉
- **Automated (passed):** repo tests cover fractional ordering, in-column/cross-column moves, automatic rebalance on precision exhaustion, transaction rollback, column key migration and workspace isolation; integration tests cover board/task CRUD, column removal reassignment, unified search, and note extraction; `/_kanban` returns `200`.
- **Manual pending:** real browser drag-and-drop across columns/reordering, WIP badge display, and task detail sheet editing.

### 6. `_assets` 上傳
- **Automated (passed):** asset repo tests cover create/list/count/find/delete and workspace isolation; `/_assets` returns `200`.
- **Manual pending:** drop/upload image & document files in browser, verify disk persistence under `WIKI_ASSETS_DIR`, and download through `/_api/assets/<id>` (live multipart upload was not automated).

### 7. `_backup` 匯出
- **Automated (passed):** `GET /_api/backup` with authenticated session returned `200` valid JSON (`formatVersion=3`, `workspaceSlug=default`, 5 pages, 5 versions) with no secret/password fields; integration test `createWorkspaceBackup` passes.
- **Manual pending:** click the download button in `/_settings` and inspect the downloaded file in a browser.

### 8. `_mcp` 工具呼叫
- **Automated (passed):** anonymous `/_mcp` → `401`; Bearer `tools/list` → `200` with 6 tools (including `get_agent_guide`); Bearer `tools/call` `list_pages` → `200` with 5 pages and no `isError`; integration tests cover expiring/revoked/scoped tokens, RBAC path filtering, JSON-RPC initialize/prompts/resources/tools.
- **Manual pending:** create a token in `/_tokens` UI, copy the generated client snippet, and connect from a real external MCP client.

## Notes
- For manual items, restart with `pnpm dev`, sign in as a local user (or create a fresh account on a reset test database), and use `lolobase_test` via `.env`.
- Live test data inserted for this smoke run lives only in `lolobase_test`; `lolobase_dev` was not reset or polluted with smoke users/tokens.
