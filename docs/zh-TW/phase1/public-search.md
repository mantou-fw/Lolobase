---
title: 公開混合搜尋與 Cmd/Ctrl+K
description: GET /w/{ws}/_api/search、3 路 RRF 排名、篩選、限制、快取、點擊追蹤與非同步 reindex。
tags:
  - phase-1
  - search
  - api
---

# 公開混合搜尋與 Cmd/Ctrl+K

Phase 1 以排序過的公開文件混合搜尋，取代原本在記憶體中掃描子字串的做法，並在公開文件外殼加入以鍵盤為優先的搜尋 modal。

## 端點

```http
GET /w/{workspace}/_api/search?q=<query>&version=<slug>&lang=<code>&tab=<slug>&limit=<1-50>
```

範例：

```bash
curl -s 'http://127.0.0.1:5173/w/default/_api/search?q=postgres&limit=5'
```

回應（`200`）：

```json
{
  "results": [
    {
      "path": "guides/database",
      "anchor": "connection-pooling",
      "title": "Database guide",
      "breadcrumb": "Guides > Database guide > Connection pooling",
      "snippet": "…connection pooling keeps the pg pool bounded…",
      "score": 0.032787
    }
  ]
}
```

每個 `path` + `anchor` 都是直接指向命中標題的深層連結（`/w/{ws}/{path}#{anchor}`）。工作區尚未索引到 `doc_chunks` 時，搜尋使用頁面層級的 fallback，`anchor` 可能為空（此時結果連到頁面本身）。

### 參數

| 參數 | 行為 |
| --- | --- |
| `q` | 查詢文字，空白會正規化，預設上限 256 字元（超過回 `400`）。空字串回傳空結果。 |
| `version` | manifest 版本 slug。省略/空值使用預設版本。未知 slug 回傳 `{ "results": [] }`（絕不會回傳其他版本的頁面）。無 pathPrefix 的預設版本會排除其他版本 `pathPrefix` 下的頁面。 |
| `lang` | 保留給 Phase 4 的語系篩選；Phase 1 接受但為 no-op。 |
| `tab` | manifest 導覽分頁的 slug 或標籤。省略/空值搜尋所有公開分頁。未知分頁回傳 `{ "results": [] }`。 |
| `limit` | 限制在 `1–50`，預設 `20`。無效值使用預設值。 |

### 狀態碼

- `200` 成功（包含空結果）。
- `400` 查詢超過設定的長度上限。
- `404` 未知工作區（一致的 not-found）。
- `429` 超過速率限制，附 `Retry-After`。

## 排名：3 路 RRF 與詞彙 fallback

結果以 Reciprocal Rank Fusion 融合（`score = Σ 1 / (60 + rank)`，`k = 60`），來源為：

1. **全文搜尋**：`doc_chunks.search_vector`（PostgreSQL `tsvector`，`'simple'` 設定，標題權重高於內容）。
2. **詞彙比對**：`pg_trgm` 相似度加上 CJK bigram（`doc_chunks.content_bigrams`，由 `lolobase_cjk_bigrams` SQL 函式產生，對應 `tokenizeSearchQuery()`）。
3. **pgvector 餘弦相似度**：在 embeddings 已設定且供應商回應正常時，使用 `doc_chunks.embedding`。

當 embeddings 未設定、供應商故障，或無法產生查詢向量時，搜尋會自動退回 2 路詞彙路徑。embedding 失敗絕不會讓整個請求失敗。

Frontmatter 的 `boost` 會乘上融合後的分數，結果依 `path#anchor` 去重。當工作區尚無 `doc_chunks` 時，同樣的融合會改在頁面層級的候選上執行。

## 索引與單一 PostgreSQL 映像

Phase 1 的索引維持在標準的 **`pgvector/pgvector:pg16`** 映像上，只使用 Lolobase 本來就需要的擴充：`pgcrypto`、`pg_trgm` 與 `vector`。**不需要 PGroonga，也不需要 pg_bigm**。

Migration `0018_phase1_search_index.sql` 在 `doc_chunks` 上加入：

- `search_vector tsvector` + GIN 索引。
- `content_bigrams text[]` + GIN 索引。
- `(heading || ' ' || content)` 的 trigram GIN 表達式索引。
- 既有的 `embedding` HNSW 餘弦索引。

繁體中文、英文與中英混合查詢都走同一條流程；精選的 eval fixture（字詞重排、單字元錯字、zh-TW/en 混合）用來守住召回率。

## 限制與環境變數

| 變數 | 預設 | 意義 |
| --- | --- | --- |
| `SEARCH_RATE_LIMIT_ANON_PER_MIN` | `60` | 匿名每分鐘請求數（以雜湊 IP bucket 計）。 |
| `SEARCH_RATE_LIMIT_USER_PER_MIN` | `120` | 已驗證使用者每分鐘請求數。 |
| `SEARCH_MAX_QUERY_CHARS` | `256` | 查詢長度上限（超過回 `400`）。 |
| `SEARCH_DEFAULT_LIMIT` | `20` | 預設結果數。 |
| `SEARCH_MAX_LIMIT` | `50` | 結果數上限。 |
| `SEARCH_CACHE_TTL_MS` | `45000` | 共用 CacheStore TTL，限制在 30–60 秒。 |

原始 IP 位址永遠不會被保存：匿名 rate-limit bucket 使用客戶端位址的 SHA-256 摘要。

## 快取與標頭

- 匿名回應可公開快取並需重新驗證（`Cache-Control` 依公開文件政策，`Vary: Cookie`），伺服器端結果快取以 `orgId`、`workspaceId`、`contentRevision`、工作區 slug、查詢、篩選、embedding 模式與 limit 為鍵。
- 已驗證請求會繞過共用快取，且一律回傳 `Cache-Control: private, no-store` 與 `Vary: Cookie`。

## Cmd/Ctrl+K modal

`PublicSearchModal.svelte` 由公開文件外殼掛載：

- `Ctrl+K` / `Cmd+K` 開啟並聚焦對話框；`Escape` 關閉。
- 輸入以 120 ms debounce 後才呼叫搜尋端點。
- `ArrowUp`/`ArrowDown` 移動選取，`Enter` 開啟結果，snippet 中會標亮符合的詞。
- 結果顯示麵包屑，並直接跳到命中的標題錨點。
- 選取結果時會送出 fire-and-forget 的點擊事件，絕不會阻擋導覽。

## 點擊追蹤

```http
POST /w/{workspace}/_api/search/click
Content-Type: application/json

{ "path": "guides/database", "anchor": "connection-pooling", "position": 1, "query": "postgres", "searchId": "optional-search-row-uuid" }
```

格式正確的請求一律回 `204`，無論頁面是否存在，因此端點不能被用來探測私有頁面。限制：body 4 KB、`position` 1–100、查詢最多 256 字元。當 `searchId` 是既有搜尋列的合法 UUID 時，點擊會附加到該列。匿名點擊共用公開搜尋的 rate limiter（獨立的 `search-click` bucket），並記錄為 `search_click` 事件與 `search_analytics`（`user_id` 可為 null）。

## 非同步 `reader.reindex`

頁面建立/更新/刪除（已發布頁面）現在會 enqueue 真正的 `reader.reindex` pg-boss job，帶有 `orgId`、`workspaceId`、受影響的 `pagePaths` 與原因。同一頁面重複 enqueue 會透過 singleton key 合併，queue 失敗也絕不會讓頁面寫入失敗。

Worker 會：

- 驗證 `orgId` 與 `workspaceId` 是合法 UUID，且工作區屬於該組織。
- 在 tenant context（RLS 安全）中執行。
- 未設定 embedding 供應商時以 no-op 跳過，避免純詞彙部署累積重試。
- 冪等地重建 chunks（內容雜湊未變者會跳過）。

營運者也可以手動執行完整或增量 reindex：

```bash
pnpm docs:reindex --workspace default --format json
pnpm docs:reindex --workspace default --page guides/database
```

## 相關文件

- [匿名公開 MCP](./public-mcp.md)
- [自架示範資料種子](./self-hosted-demo.md)
