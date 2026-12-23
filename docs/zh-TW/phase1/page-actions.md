---
title: 頁面操作、Markdown 協商與探索標頭
description: Contextual 頁面選單、copy-markdown 追蹤、Accept text/markdown 協商與 HTTP Link 探索標頭。
tags:
  - phase-1
  - docs
  - api
---

# 頁面操作、Markdown 協商與探索標頭

Phase 1 讓公開文件頁面更容易交給人類或 agent：contextual 選單、純 Markdown 的內容協商，以及機器可讀的探索標頭。

## Contextual 頁面選單

每個公開文件頁面的標頭都會顯示 **Page actions**（`PublicPageActions.svelte`）：

| 操作 | 功能 |
| --- | --- |
| **Copy page** | 取得頁面的原始 Markdown、複製到剪貼簿，然後記錄 `copy_markdown` 事件。 |
| **View as Markdown** | 開啟 `/w/{workspace}/{path}.md`。 |
| **Open in ChatGPT / Claude / Perplexity** | 以 `Read {canonical page URL}` 提示開啟對應服務。 |
| **Copy MCP URL** | 複製可供 agent 設定的絕對 `/w/{workspace}/mcp` URL。 |
| **Add to Cursor / VS Code** | 以工作區 MCP URL 開啟 IDE 的 MCP 安裝 deep link。 |

所有連結都由固定的 `https`/`cursor:`/`vscode:` scheme 加上 percent-encoded 頁面路徑組成；頁面或 manifest 內容永遠無法注入 `javascript:` 或 `data:` URL。

### Manifest 設定

`docs.json` 中選用的 `contextual` 區塊可控制選單。每個欄位預設都啟用，因此既有 manifest 行為不變：

```json
{
  "contextual": {
    "enabled": true,
    "actions": {
      "copyPage": true,
      "viewMarkdown": true,
      "openIn": true,
      "copyMcpUrl": true,
      "ide": true
    }
  }
}
```

設 `"enabled": false` 可隱藏選單，或個別停用動作。未知鍵會被嚴格的 manifest schema 拒絕。

## Copy-markdown 追蹤

```http
POST /w/{workspace}/_api/copy-markdown
Content-Type: application/json

{ "pagePath": "guides/start" }
```

- 接受 `pagePath` 或 `path` 別名，body 上限 4 KB（超過回 HTTP `413`）。
- 透過公開文件政策確認頁面是 public、已發布且未被排除；其他情況一律回一致的 `404`。
- 寫入 `docs_events` 與統一的 `events` 表，`actor_kind: 'human'`；原始 IP 位址永不保存。
- 速率限制：`COPY_MARKDOWN_RATE_LIMIT_PER_MIN`（預設 `30`）每個雜湊 IP bucket，超過回 `429` + `Retry-After`。Body 上限：`COPY_MARKDOWN_MAX_BODY_BYTES`（預設 `4096`）。
- 回傳 `{ "recorded": true }` 與 `Cache-Control: no-store`。

## `Accept: text/markdown` 協商

在公開文件 HTML URL（`/w/{workspace}/...`，排除 `/mcp`、`_api`、assets 與 `.md`）上，若請求明確偏好 Markdown，Lolobase 會回傳乾淨的純 Markdown 表示。

決定性規則：

1. `text/markdown` 必須**明確列出**且 `q > 0`。
2. 其 q 值必須嚴格高於所有同樣接受 `text/html` 的 media range（`text/html`、`text/*`、`*/*`）。
3. 同分時回傳 HTML；只有萬用字元絕不會選到 Markdown。

| `Accept` | 回應 |
| --- | --- |
| `text/markdown` | Markdown |
| `text/markdown;q=0.9, text/html;q=0.8` | Markdown |
| `text/markdown, text/html` | HTML（同分） |
| `text/markdown;q=0.8, */*;q=0.8` | HTML（與萬用字元同分） |
| `text/markdown;q=0` | HTML |
| `*/*` 或 `text/*` | HTML |

Markdown 回應為 `Content-Type: text/markdown; charset=utf-8`，並帶 `Vary: Accept, Cookie`。匿名呼叫者維持公開的重新驗證政策（含 `ETag`）；已驗證呼叫者維持 `Cache-Control: private, no-store`。

```bash
curl -s -H 'Accept: text/markdown' http://127.0.0.1:5173/w/default/index
curl -s http://127.0.0.1:5173/w/default/index.md
```

## `Link` 探索標頭

解析成功的公開文件 HTML 回應會包含：

```http
Link: </llms.txt>; rel="llms", </w/default/index.md>; rel="alternate"; type="text/markdown", </w/default/mcp>; rel="mcp"
```

Agent 不需解析 HTML，就能探索 Markdown 索引（`/llms.txt`）、頁面的原始 Markdown alternate 與匿名 MCP 端點。標頭目標為根相對且經 percent-encode，因此頁面路徑無法注入標頭語法。

## 快取摘要

- 公開 HTML 與 Markdown：公開快取政策並需重新驗證（協商回應帶 `Vary: Accept, Cookie`），支援 `ETag`。
- 已驗證請求：`Cache-Control: private, no-store`。
- `copy-markdown` 與 MCP 端點：`no-store`。
- 重新導向（manifest 或 `.md` → HTML）：`308` 搭配 `no-store`。

## 相關文件

- [公開混合搜尋](./public-search.md)
- [匿名公開 MCP](./public-mcp.md)
