---
title: Code Blocks, Tabs & CodeGroup, Mermaid
description: Server-side Shiki highlighting, fence metadata, copy buttons, accessible Tabs/CodeGroup and public Mermaid hydration.
tags:
  - phase-1
  - code
  - markdown
---

# Code Blocks, Tabs & CodeGroup, Mermaid

Phase 1 upgrades every fenced code block in Lolobase's Markdown pipeline and makes the interactive documentation components accessible and keyboard-operable.

## Server-side Shiki highlighting

Code is highlighted on the server with [Shiki](https://shiki.style/) using the `github-light` and `github-dark` themes. Both themes are emitted as CSS custom properties (`--shiki-light`, `--shiki-dark`, `--shiki-light-bg`, `--shiki-dark-bg`) on token spans, so switching the site theme is pure CSS: no highlighter JavaScript is shipped to the browser.

- A curated grammar set covers bash/shell, C#, C++, CSS, diff, Dockerfile, Go, HTML, HTTP, Java, JavaScript, JSX, JSON, Kotlin, Markdown, PHP, Python, Ruby, Rust, SQL, Swift, TOML, TSX, TypeScript, XML and YAML, plus common aliases (`js`, `ts`, `py`, `sh`, `yml`, `c#`, `c++`, `golang`, …).
- Unknown or plain-text languages still render as escaped text; they never become raw HTML.
- Very large blocks fall back to an escaped plain block (Shiki runs only up to 60,000 code characters; blocks over 5,000 rendered lines are always plain).
- Highlighting is cached per rendered block, so repeated renders of the same code are cheap.

## Fence metadata

Add metadata after the language in a fence:

````markdown
```ts title="src/lib/hello.ts" {2,4-5} showLineNumbers
export function hello(name: string) {
	const greeting = `Hello, ${name}`;
	return greeting;
}
```
````

| Metadata | Effect |
| --- | --- |
| `title="..."` or `filename="..."` | Sanitized header label (also used as the accessible code label). Plain text only, max 200 characters. |
| `{1,3-5}` | Highlights the listed 1-based lines and ranges. Numeric ranges only. |
| `showLineNumbers` (alias `lineNumbers`) | Renders line numbers. |
| `diff` | Marks lines starting with `+` / `-` as additions / removals. |
| `wrap` | Wraps long lines instead of horizontal scrolling. |
| `expandable` | Renders the block inside a collapsible `<details>` element. |

Boolean flags accept `true`/`false`, `1`/`0`, `yes`/`no`, `on`/`off`; a bare flag means `true`. Unknown tokens are ignored, and every value is treated as text and sanitized.

## Copy button

Every code block on a public docs page gets a **Copy** button inserted by the bundled public-markdown enhancer. It copies the visible code text only (no line numbers or title chrome), shows `Copied` feedback, and falls back to a selection-based copy when the Clipboard API is unavailable. The button is created with DOM APIs, not inline HTML.

## Tabs and CodeGroup

`Tabs` and `CodeGroup` render semantic ARIA markup and become interactive after hydration:

- `role="tablist"`, `role="tab"` buttons and `role="tabpanel"` panels with `aria-selected`, `aria-controls` and `aria-labelledby`.
- Keyboard support: `ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown` move between tabs, `Home`/`End` jump to the first/last tab, `Enter`/`Space` activate.
- `CodeGroup` remembers your preferred language in `localStorage` under `lolobase:code-group-language`, so choosing Python in one block switches every other `CodeGroup` on the page and is restored on your next visit.

<Tabs>
<Tab title="JavaScript">
```js title="greet.js"
export const greet = (name) => `Hello, ${name}`;
```
</Tab>
<Tab title="Python">
```python title="greet.py"
def greet(name: str) -> str:
    return f"Hello, {name}"
```
</Tab>
<Tab title="TypeScript">
```ts title="greet.ts" {2} showLineNumbers
export function greet(name: string): string {
	return `Hello, ${name}`;
}
```
</Tab>
</Tabs>

<CodeGroup title="HTTP client examples">
```bash title="curl"
curl -s http://127.0.0.1:5173/w/default/_api/search?q=hello
```

```js title="fetch"
const response = await fetch('/w/default/_api/search?q=hello');
const { results } = await response.json();
```

```python title="requests"
import requests
response = requests.get('http://127.0.0.1:5173/w/default/_api/search', params={'q': 'hello'})
```
</CodeGroup>

<Callout type="tip" title="Authoring tip">
Keep one code block per `Tab` and give each block a language or `title`. `CodeGroup` uses the block language to build its tab labels and to sync the reader's preference.
</Callout>

## Mermaid on public docs

On public `/w/*` pages, Mermaid fences are hydrated in the browser after the server-rendered placeholder:

- Mermaid is initialized with `MERMAID_INIT_OPTIONS` (`securityLevel: 'strict'`, `htmlLabels: false`).
- The generated SVG is treated as untrusted: it is parsed, hardened with the strict SVG allowlist (`hardenSvgElement`) and only then inserted into the document.
- A diagram that fails to render shows an accessible error message; it never breaks the rest of the page.

```mermaid
flowchart LR
  A[Markdown] --> B[Server render]
  B --> C{Client enhancer}
  C --> D[Copy button]
  C --> E[Tabs / CodeGroup]
  C --> F[Mermaid + SVG hardening]
```

## Security notes

- No inline `<script>` is emitted for Markdown output; all enhancement runs from bundled app modules under the CSP `script-src 'self'` policy.
- The sanitizer allowlist only accepts the Shiki/fence attributes above, with CSS custom properties restricted to hex colors and `data-*` values validated (language tokens, highlighted line lists, bounded titles).
- Fence titles and tab labels are escaped text, never HTML.

## Related

- [Public hybrid search](./public-search.md)
- [Self-hosted demo seed](./self-hosted-demo.md)
