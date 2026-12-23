---
title: Page Actions, Markdown Negotiation & Discovery Headers
description: The contextual page menu, copy-markdown tracking, Accept text/markdown negotiation and HTTP Link discovery headers.
tags:
  - phase-1
  - docs
  - api
---

# Page Actions, Markdown Negotiation & Discovery Headers

Phase 1 makes public documentation pages easy to hand to a human or an agent: a contextual menu, content negotiation for plain Markdown, and machine-readable discovery headers.

## Contextual page menu

Every public docs page header renders **Page actions** (`PublicPageActions.svelte`):

| Action | What it does |
| --- | --- |
| **Copy page** | Fetches the page's raw Markdown, copies it to the clipboard, then records a `copy_markdown` event. |
| **View as Markdown** | Opens `/w/{workspace}/{path}.md`. |
| **Open in ChatGPT / Claude / Perplexity** | Opens the provider with a `Read {canonical page URL}` prompt. |
| **Copy MCP URL** | Copies the absolute `/w/{workspace}/mcp` URL for agent configuration. |
| **Add to Cursor / VS Code** | Opens the IDE MCP install deep link with the workspace MCP URL. |

All links are built from fixed `https`/`cursor:`/`vscode:` schemes with percent-encoded page paths; page or manifest content can never inject a `javascript:` or `data:` URL.

### Manifest configuration

The optional `contextual` block in `docs.json` controls the menu. Every field defaults to enabled, so existing manifests keep working unchanged:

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

Set `"enabled": false` to hide the menu, or disable individual actions. Unknown keys are rejected by the strict manifest schema.

## Copy-markdown tracking

```http
POST /w/{workspace}/_api/copy-markdown
Content-Type: application/json

{ "pagePath": "guides/start" }
```

- Accepts `pagePath` or the `path` alias, max 4 KB body (HTTP `413` above it).
- Verifies through the public docs policy that the page is public, published and non-excluded; everything else returns a uniform `404`.
- Records into `docs_events` and the unified `events` table with `actor_kind: 'human'`; raw IP addresses are never persisted.
- Rate limit: `COPY_MARKDOWN_RATE_LIMIT_PER_MIN` (default `30`) per hashed-IP bucket, returning `429` + `Retry-After`. Body cap: `COPY_MARKDOWN_MAX_BODY_BYTES` (default `4096`).
- Returns `{ "recorded": true }` with `Cache-Control: no-store`.

## `Accept: text/markdown` negotiation

On a public docs HTML URL (`/w/{workspace}/...`, excluding `/mcp`, `_api`, assets and `.md`), Lolobase serves the clean plain Markdown representation when the request explicitly prefers it.

The deterministic rule:

1. `text/markdown` must be **explicitly listed** with `q > 0`.
2. Its q-value must be strictly higher than every media range that also accepts `text/html` (`text/html`, `text/*`, `*/*`).
3. Ties serve HTML, and wildcards alone never select Markdown.

| `Accept` | Response |
| --- | --- |
| `text/markdown` | Markdown |
| `text/markdown;q=0.9, text/html;q=0.8` | Markdown |
| `text/markdown, text/html` | HTML (tie) |
| `text/markdown;q=0.8, */*;q=0.8` | HTML (tie with wildcard) |
| `text/markdown;q=0` | HTML |
| `*/*` or `text/*` | HTML |

The Markdown response is `Content-Type: text/markdown; charset=utf-8` with `Vary: Accept, Cookie`. Anonymous callers keep the public revalidation policy (with `ETag`); authenticated callers stay `Cache-Control: private, no-store`.

```bash
curl -s -H 'Accept: text/markdown' http://127.0.0.1:5173/w/default/index
curl -s http://127.0.0.1:5173/w/default/index.md
```

## `Link` discovery headers

Resolved public docs HTML responses include:

```http
Link: </llms.txt>; rel="llms", </w/default/index.md>; rel="alternate"; type="text/markdown", </w/default/mcp>; rel="mcp"
```

Agents can discover the Markdown index (`/llms.txt`), the page's raw Markdown alternate, and the anonymous MCP endpoint without parsing HTML. Header targets are root-relative and percent-encoded, so a page path cannot inject header syntax.

## Caching summary

- Public HTML and Markdown: public cache policy with revalidation (`Vary: Accept, Cookie` on negotiated responses), `ETag` supported.
- Authenticated requests: `Cache-Control: private, no-store`.
- `copy-markdown` and the MCP endpoint: `no-store`.
- Redirects (manifest or `.md` → HTML): `308` with `no-store`.

## Related

- [Public hybrid search](./public-search.md)
- [Anonymous public MCP](./public-mcp.md)
