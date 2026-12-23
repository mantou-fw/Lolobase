---
title: 自架示範資料種子
description: 用雙語 Lolobase 文件示範重現互動程式碼區塊、混合搜尋、docs.json manifest 與匿名 MCP。
tags:
  - phase-1
  - demo
  - self-hosting
---

# 自架示範資料種子

`pnpm demo:seed` 會把 `docs/` 下的 Markdown 目錄樹匯入工作區成為公開頁面、匯入 `docs/docs.json`，讓你得到一個涵蓋所有 Phase 1 讀者功能的示範：

- Shiki 高亮的程式碼區塊，含標題、標亮行、行號、diff、wrap 與可收合 fence。
- 互動式 `Tabs` 與 `CodeGroup`（跨區塊語言同步）。
- 公開頁面上 hydration 的 Mermaid 圖表。
- 可一起搜尋的英文與繁體中文（zh-TW）頁面。
- 含導覽分頁、品牌、排除規則與 contextual 頁面操作的 manifest。
- 位於 `/w/demo/mcp` 的匿名公開 MCP，以及 `/w/demo/_api/search` 的混合搜尋 API。

## 前置需求

- Node.js 22.15+ 與 pnpm 10+。
- PostgreSQL 15+（以 17 測試）並具備 `pgcrypto`、`pg_trgm` 與 `vector`（pgvector 0.5+）。
  - 或使用 Docker Compose，它使用單一標準 `pgvector/pgvector:pg16` 映像。
  - 不需要 PGroonga 或 pg_bigm 擴充。

## 1. 安裝與設定

```bash
pnpm install
cp .env.example .env
```

編輯 `.env` 以符合你的資料庫：

```dotenv
DATABASE_URL=postgres://lolobase_app:change-me@127.0.0.1:5432/lolobase
MIGRATION_DATABASE_URL=postgres://lolobase:change-me@127.0.0.1:5432/lolobase
PUBLIC_SITE_URL=http://127.0.0.1:5173
ORIGIN=http://127.0.0.1:5173
```

`MIGRATION_DATABASE_URL`（admin/owner）用於 bootstrap migration、seed 與角色授權；`DATABASE_URL` 是非 superuser 的執行角色。擴充必須已可由 admin 角色建立/安裝，或由 superuser 預先建立：

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;
```

## 2. 種入示範工作區

```bash
pnpm demo:seed
```

預設：工作區 `demo`、來源目錄 `docs/`、manifest `docs/docs.json`。需要時可覆寫：

```bash
pnpm demo:seed --workspace demo --dir docs --manifest docs/docs.json
```

指令會：

1. 執行 `bootstrapDb()`（擴充、Drizzle migrations、預設工作區/角色）。
2. 若 `demo` 工作區不存在則建立（首頁 `index`）。
3. 在 `--dir` 下建立或更新每個 Markdown 頁面（未變更的頁面會跳過）。
4. 將匯入頁面標記為 `visibility=public` + `status=published`。
5. 匯入 `docs.json` manifest（導覽、品牌、`exclude`、`contextual` 操作）。

manifest `exclude` 規則列出的路徑不會被匯入。指令可安全重複執行：未變更的頁面會跳過，變更的頁面會建立新版本（刪除來源檔案不會刪除已匯入的頁面）。

## 3. 啟動伺服器

```bash
pnpm dev
```

開啟：

- 示範文件首頁：<http://127.0.0.1:5173/w/demo>
- 繁體中文首頁：<http://127.0.0.1:5173/w/demo/zh-tw/index>

在全新資料庫上建立的第一個帳號會成為管理員，可編輯頁面；匿名訪客只會看到公開頁面。

## 4. 驗證 Phase 1 功能

搜尋（也可在任何公開頁面試 `Cmd/Ctrl+K` modal）：

```bash
curl -s 'http://127.0.0.1:5173/w/demo/_api/search?q=%E7%A8%8B%E5%BC%8F%E7%A2%BC'
curl -s 'http://127.0.0.1:5173/w/demo/_api/search?q=shiki&tab=english&limit=5'
```

Markdown 協商與探索標頭：

```bash
curl -sI http://127.0.0.1:5173/w/demo/index | grep -i '^link:'
curl -s -H 'Accept: text/markdown' http://127.0.0.1:5173/w/demo/index
```

匿名 MCP（免 token）：

```bash
curl -s -X POST http://127.0.0.1:5173/w/demo/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

連接 client：

```bash
claude mcp add --transport http lolobase-docs http://127.0.0.1:5173/w/demo/mcp
```

或在公開頁面使用 **Page actions → Add to Cursor / Add to VS Code**。

## 5. 選用：啟用 embedding 搜尋

詞彙搜尋（FTS + trigram/CJK bigram）不需要任何模型。若要加入 pgvector 召回路徑：

```dotenv
EMBEDDING_API_URL=http://127.0.0.1:11434/v1/embeddings
EMBEDDING_MODEL=nomic-embed-text
# EMBEDDING_API_KEY=...   # 只有供應商要求時才需要
```

接著索引示範文件：

```bash
pnpm docs:reindex --workspace demo
# 或一次完成 seed + index：
pnpm demo:seed --reindex
```

當 embeddings 不存在或供應商無法使用時，搜尋會自動退回 2 路詞彙路徑。

## 6. 選用：Docker Compose

在乾淨 VM 上可用單一 `pgvector/pgvector:pg16` 映像跑完整 stack：

```bash
cp .env.example .env
# 先設定真正的 POSTGRES_PASSWORD / APP_DB_PASSWORD / AUTH_DB_PASSWORD / secrets
docker compose up -d --build
```

Compose 執行映像只包含建置後的應用程式，因此請在主機的 repo checkout 中，對外露的 PostgreSQL 連接埠（預設 `127.0.0.1:5432`）執行 seed：

```bash
DATABASE_URL=postgres://lolobase_app:<APP_DB_PASSWORD>@127.0.0.1:5432/lolobase \
MIGRATION_DATABASE_URL=postgres://lolobase:<POSTGRES_PASSWORD>@127.0.0.1:5432/lolobase \
pnpm demo:seed
```

然後開啟 <http://127.0.0.1:3000/w/demo>。若主機的 `5432` 已被占用，在 `.env` 設 `POSTGRES_PORT=5433` 並將上方改成 `127.0.0.1:5433`。

## 環境變數說明

| 變數 | 用途 |
| --- | --- |
| `DATABASE_URL` / `MIGRATION_DATABASE_URL` | 執行時 app 角色 / admin bootstrap 角色。 |
| `PUBLIC_SITE_URL` / `ORIGIN` | 標準 URL、OpenGraph、sitemap 與 SvelteKit origin。 |
| `WIKI_SESSION_SECRET` / `BETTER_AUTH_SECRET` | Session/cookie 簽章（本機自動產生；共享主機請設定真值）。 |
| `EMBEDDING_API_URL` / `EMBEDDING_MODEL` / `EMBEDDING_API_KEY` | 選用的 OpenAI 相容 embedding 供應商。 |
| `SEARCH_*` | 公開搜尋速率限制、查詢上限、預設 limit 與快取 TTL。 |
| `MCP_*` | 公開 MCP body/batch/併發與速率限制。 |
| `COPY_MARKDOWN_*` | Copy-page 追蹤的速率限制與 body 上限。 |

所有限制都有安全預設值；詳見 [.env.example](https://github.com/mantou-fw/Lolobase/blob/main/.env.example) 或各功能頁面。

## 清理

示範位於獨立工作區。完成後可從工作區管理介面（`/_workspaces`）刪除，或在測試時指向免洗資料庫。

## 相關文件

- [程式碼區塊、Tabs / CodeGroup 與 Mermaid](./code-blocks.md)
- [公開混合搜尋](./public-search.md)
- [匿名公開 MCP](./public-mcp.md)
