---
title: Lolobase 文件
description: Lolobase 產品文件，提供英文與繁體中文（zh-TW）版本。
tags:
  - docs
  - index
---

# Lolobase 文件

Lolobase 是建構於 SvelteKit 與 PostgreSQL 之上、可自架的文件與知識庫。本文件涵蓋 Phase 1 的讀者體驗，以及用來驗證這些功能的雙語示範工作區。

## 繁體中文（Traditional Chinese）

- [程式碼區塊、Tabs / CodeGroup 與 Mermaid](./phase1/code-blocks.md)
- [公開混合搜尋與 Cmd/Ctrl+K](./phase1/public-search.md)
- [匿名公開 MCP](./phase1/public-mcp.md)
- [頁面操作、Markdown 協商與探索標頭](./phase1/page-actions.md)
- [自架示範資料種子](./phase1/self-hosted-demo.md)

## English

- [English documentation home](../index.md)
- [Code blocks, Tabs & CodeGroup, Mermaid](./phase1/code-blocks.md)
- [Public hybrid search & Cmd/Ctrl+K](./phase1/public-search.md)
- [Anonymous public MCP](./phase1/public-mcp.md)
- [Page actions, Markdown negotiation & discovery headers](./phase1/page-actions.md)
- [Self-hosted demo seed](./phase1/self-hosted-demo.md)

## 關於本文件集

`docs/` 下的 Markdown 由 `pnpm docs:check` 驗證（frontmatter、連結、錨點、`docs.json` manifest 與 OpenAPI 規格）。同一棵目錄同時是示範用的 fixture：`pnpm demo:seed` 會把它匯入工作區，讓你得到可搜尋的英文與繁體中文頁面、互動式程式碼元件、含 contextual 設定的 manifest，以及可直接連線的公開 MCP 端點。
