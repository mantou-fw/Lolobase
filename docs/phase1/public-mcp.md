---
title: Anonymous Public MCP
description: Read-only MCP at /w/{workspace}/mcp with search_docs, get_page, list_nav, list_nav_tree and list_api_endpoints.
tags:
  - phase-1
  - mcp
  - agents
---

# Anonymous Public MCP

Phase 1 adds a token-free, read-only MCP endpoint so anyone reading public documentation can connect an AI coding agent (Claude Code, Cursor, VS Code, Codex, …) to it.

## Endpoint and transport

```text
http://127.0.0.1:5173/w/{workspace}/mcp
```

- Streamable HTTP JSON-RPC 2.0, MCP protocol version `2025-03-26`.
- `POST` sends JSON-RPC messages; `GET` returns a small endpoint descriptor (or `405` when it asks for an SSE stream); `OPTIONS` answers CORS preflight.
- `DELETE` is **not** supported in Phase 1 and returns `405 Method Not Allowed` with `Allow: GET, POST, OPTIONS`.
- Responses are always `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and CORS-open (`Access-Control-Allow-Origin: *`) for browser-based MCP clients.
- The route is excluded from public docs HTML handling, so it is never HTML-cached.

Supported JSON-RPC methods: `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call`. Resources, prompts and every write method are intentionally absent.

## Tools

| Tool | Arguments | Returns |
| --- | --- | --- |
| `search_docs` | `query` (or `q`), optional `version`, `tab`, `lang`, `limit` | `{ results: [{ path, anchor, title, breadcrumb, snippet, score }] }` from the same hybrid search as the public API. |
| `get_page` | `path` (or `slug`) | `{ path, title, description, icon, content, updatedAt }` as Markdown. |
| `list_nav` | none | `{ groups, tabs, versions }` containing only exposed public pages. |
| `list_nav_tree` | none | Identical alias of `list_nav` for existing MCP clients. |
| `list_api_endpoints` | none | `{ endpoints: [...] }` from public OpenAPI specs exposed by the workspace; `{ "endpoints": [] }` when none exist. |

Every tool is annotated `readOnlyHint: true`. There are no write tools on this endpoint.

## Visibility and privacy

The endpoint resolves the organization from the request host and the workspace from `[workspace]`, then enforces `anonymousReader()` + `canRead()` + manifest `exclude`:

- Only `visibility=public`, published, non-excluded pages are readable or searchable.
- Private, draft, workspace-only, manifest-excluded, cross-org and missing pages all return the **same** `Page not found.` error. The endpoint never reveals whether a page exists.
- Tool arguments can never select another workspace.

## Limits

Shared with `/_mcp` and configurable through the same environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MCP_MAX_BODY_BYTES` | `1048576` | Maximum request body (1 MB → HTTP `413`). |
| `MCP_MAX_BATCH_ITEMS` | `20` | Maximum JSON-RPC batch items (HTTP `400` / `-32600`). |
| `MCP_MAX_BATCH_CONCURRENCY` | `4` | Concurrent database operations per batch. |
| `MCP_IP_RATE_LIMIT_PER_MIN` | `60` | Requests per minute per hashed-IP bucket (`429` + `Retry-After`). |
| `MCP_TOKEN_RATE_LIMIT_PER_MIN` | `120` | Token limit used by the authenticated `/_mcp` endpoint. |

Raw IP addresses are never stored: anonymous buckets use a SHA-256 digest of the client address.

## Connecting a client

Claude Code:

```bash
claude mcp add --transport http lolobase-docs http://127.0.0.1:5173/w/default/mcp
```

Cursor / VS Code: open a public docs page and use **Page actions → Add to Cursor** or **Add to VS Code**. The generated deep link embeds the workspace MCP URL.

Any client that accepts a remote HTTP MCP server:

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

## Trying it with curl

```bash
curl -s -X POST http://127.0.0.1:5173/w/default/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -s -X POST http://127.0.0.1:5173/w/default/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_docs","arguments":{"query":"postgres"}}}'
```

## Related

- [Public hybrid search](./public-search.md)
- [Page actions, Markdown negotiation & discovery headers](./page-actions.md)
- [Self-hosted demo seed](./self-hosted-demo.md)
