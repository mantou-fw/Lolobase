---
title: Lolobase Documentation
description: Product documentation for Lolobase in English and Traditional Chinese (zh-TW).
tags:
  - docs
  - index
---

# Lolobase Documentation

Lolobase is a self-hostable documentation and knowledge base built on SvelteKit and PostgreSQL. This documentation covers the reader experience shipped in Phase 1 and the bilingual demo workspace used to verify it.

## English

- [Code blocks, Tabs & CodeGroup, Mermaid](./phase1/code-blocks.md)
- [Public hybrid search & Cmd/Ctrl+K](./phase1/public-search.md)
- [Anonymous public MCP](./phase1/public-mcp.md)
- [Page actions, Markdown negotiation & discovery headers](./phase1/page-actions.md)
- [Self-hosted demo seed](./phase1/self-hosted-demo.md)

## 繁體中文 (Traditional Chinese)

- [繁中文件首頁](./zh-TW/index.md)
- [程式碼區塊、Tabs / CodeGroup 與 Mermaid](./zh-TW/phase1/code-blocks.md)
- [公開混合搜尋與 Cmd/Ctrl+K](./zh-TW/phase1/public-search.md)
- [匿名公開 MCP](./zh-TW/phase1/public-mcp.md)
- [頁面操作、Markdown 協商與探索標頭](./zh-TW/phase1/page-actions.md)
- [自架示範資料種子](./zh-TW/phase1/self-hosted-demo.md)

## About this docs set

The Markdown under `docs/` is validated by `pnpm docs:check` (frontmatter, links, anchors, `docs.json` manifest and OpenAPI specs). The same tree doubles as the demo fixture: `pnpm demo:seed` imports it into a workspace so you get searchable English and Traditional Chinese pages, interactive code components, a manifest with contextual configuration, and a public MCP endpoint.
