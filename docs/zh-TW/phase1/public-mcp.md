---
title: 匿名公開 MCP
description: 位於 /w/{workspace}/mcp 的唯讀 MCP，提供 search_docs、get_page、list_nav、list_nav_tree 與 list_api_endpoints。
tags:
  - phase-1
  - mcp
  - agents
---

# 匿名公開 MCP

Phase 1 加入免 token 的唯讀 MCP 端點，讓任何閱讀公開文件的人都能把 AI coding agent（Claude Code、Cursor、VS Code、Codex 等）接上文件。

## 端點與傳輸

```text
http://127.0.0.1:5173/w/{workspace}/mcp
```

- Streamable HTTP JSON-RPC 2.0，MCP protocol version `2025-03-26`。
- `POST` 傳送 JSON-RPC 訊息；`GET` 回傳小型端點描述（若要求 SSE 串流則回 `405`）；`OPTIONS` 處理 CORS preflight。
- Phase 1 **不支援** `DELETE`，會回 `405 Method Not Allowed` 與 `Allow: GET, POST, OPTIONS`。
- 回應一律為 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`，並開放 CORS（`Access-Control-Allow-Origin: *`）供瀏覽器型 MCP client 使用。
- 此路由被排除在公開文件 HTML 處理之外，因此絕不會被當成 HTML 快取。

支援的 JSON-RPC 方法：`initialize`、`notifications/initialized`、`ping`、`tools/list` 與 `tools/call`。刻意不提供 resources、prompts 與任何寫入方法。

## 工具

| 工具 | 參數 | 回傳 |
| --- | --- | --- |
| `search_docs` | `query`（或 `q`），可選 `version`、`tab`、`lang`、`limit` | `{ results: [{ path, anchor, title, breadcrumb, snippet, score }] }`，與公開 API 相同的混合搜尋。 |
| `get_page` | `path`（或 `slug`） | `{ path, title, description, icon, content, updatedAt }`，content 為 Markdown。 |
| `list_nav` | 無 | `{ groups, tabs, versions }`，只包含公開頁面。 |
| `list_nav_tree` | 無 | `list_nav` 的相同別名，供既有 MCP client 相容。 |
| `list_api_endpoints` | 無 | 工作區公開 OpenAPI 規格中的 `{ endpoints: [...] }`；沒有公開規格時為 `{ "endpoints": [] }`。 |

每個工具都標註 `readOnlyHint: true`。此端點沒有任何寫入工具。

## 可見性與隱私

端點從請求 host 解析組織、從 `[workspace]` 解析工作區，然後強制 `anonymousReader()` + `canRead()` + manifest `exclude`：

- 只有 `visibility=public`、已發布、未被排除的頁面可讀取或搜尋。
- 私有、草稿、僅工作區、manifest 排除、跨組織與不存在的頁面，全部回傳**相同**的 `Page not found.` 錯誤。端點絕不透露頁面是否存在。
- 工具參數永遠無法選取其他工作區。

## 限制

與 `/_mcp` 共用，並可透過相同環境變數調整：

| 變數 | 預設 | 意義 |
| --- | --- | --- |
| `MCP_MAX_BODY_BYTES` | `1048576` | 請求 body 上限（1 MB → HTTP `413`）。 |
| `MCP_MAX_BATCH_ITEMS` | `20` | JSON-RPC batch 最大項目數（HTTP `400` / `-32600`）。 |
| `MCP_MAX_BATCH_CONCURRENCY` | `4` | 每個 batch 的並行資料庫操作數。 |
| `MCP_IP_RATE_LIMIT_PER_MIN` | `60` | 每分鐘每雜湊 IP bucket 的請求數（`429` + `Retry-After`）。 |
| `MCP_TOKEN_RATE_LIMIT_PER_MIN` | `120` | 已驗證 `/_mcp` 端點使用的 token 限制。 |

原始 IP 位址永遠不會被保存：匿名 bucket 使用客戶端位址的 SHA-256 摘要。

## 連接 client

Claude Code：

```bash
claude mcp add --transport http lolobase-docs http://127.0.0.1:5173/w/default/mcp
```

Cursor / VS Code：在公開文件頁面使用 **Page actions → Add to Cursor** 或 **Add to VS Code**，產生的 deep link 會內嵌工作區 MCP URL。

任何接受遠端 HTTP MCP server 的 client：

```json
{
  "mcpServers": {
    "lolobase-docs": {
      "type": "http",
      "url": "http://127.0.0.1:5173/w/default/mcp"
    }
  }
}
```

## 用 curl 測試

```bash
curl -s -X POST http://127.0.0.1:5173/w/default/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -s -X POST http://127.0.0.1:5173/w/default/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_docs","arguments":{"query":"postgres"}}}'
```

## 相關文件

- [公開混合搜尋](./public-search.md)
- [頁面操作、Markdown 協商與探索標頭](./page-actions.md)
- [自架示範資料種子](./self-hosted-demo.md)
