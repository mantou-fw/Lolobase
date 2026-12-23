---
title: 程式碼區塊、Tabs / CodeGroup 與 Mermaid
description: 伺服器端 Shiki 語法高亮、fence metadata、複製按鈕、無障礙 Tabs/CodeGroup 與公開頁面的 Mermaid hydration。
tags:
  - phase-1
  - code
  - markdown
---

# 程式碼區塊、Tabs / CodeGroup 與 Mermaid

Phase 1 升級了 Lolobase Markdown 流程中的每一個 fenced code block，並讓互動式文件元件具備無障礙語意與鍵盤操作。

## 伺服器端 Shiki 語法高亮

程式碼在伺服器端以 [Shiki](https://shiki.style/) 搭配 `github-light` 與 `github-dark` 兩個主題進行高亮。兩個主題都以 CSS 自訂屬性（`--shiki-light`、`--shiki-dark`、`--shiki-light-bg`、`--shiki-dark-bg`）輸出在 token span 上，因此切換網站主題純粹是 CSS：瀏覽器不會下載高亮器的 JavaScript。

- 精選的 grammar 涵蓋 bash/shell、C#、C++、CSS、diff、Dockerfile、Go、HTML、HTTP、Java、JavaScript、JSX、JSON、Kotlin、Markdown、PHP、Python、Ruby、Rust、SQL、Swift、TOML、TSX、TypeScript、XML 與 YAML，以及常見別名（`js`、`ts`、`py`、`sh`、`yml`、`c#`、`c++`、`golang` 等）。
- 未知或純文字語言仍會以轉義文字呈現，絕不會變成原始 HTML。
- 過大的區塊會退回為轉義後的純文字區塊（Shiki 最多處理 60,000 個程式碼字元；超過 5,000 行的區塊一律視為純文字）。
- 高亮結果會依區塊快取，因此同一段程式碼重複渲染的成本很低。

## Fence metadata

在 fence 的語言後加上 metadata：

````markdown
```ts title="src/lib/hello.ts" {2,4-5} showLineNumbers
export function hello(name: string) {
	const greeting = `Hello, ${name}`;
	return greeting;
}
```
````

| Metadata | 效果 |
| --- | --- |
| `title="..."` 或 `filename="..."` | 經過清理的標題列（同時作為程式碼的無障礙標籤）。僅純文字，最多 200 字元。 |
| `{1,3-5}` | 標亮指定的 1 起始行號與範圍，僅接受數字範圍。 |
| `showLineNumbers`（別名 `lineNumbers`） | 顯示行號。 |
| `diff` | 將以 `+` / `-` 開頭的行標示為新增 / 刪除。 |
| `wrap` | 長行自動換行，而非水平捲動。 |
| `expandable` | 將區塊放入可收合的 `<details>` 元素。 |

布林旗標接受 `true`/`false`、`1`/`0`、`yes`/`no`、`on`/`off`；單獨寫旗標名稱代表 `true`。未知的 token 會被忽略，所有值都視為文字並經過清理。

## 複製按鈕

每個公開文件頁面上的程式碼區塊都會由內建的 public-markdown enhancer 插入一個 **Copy** 按鈕。它只複製可見的程式碼文字（不含行號或標題），按下後顯示 `Copied` 回饋；當 Clipboard API 不可用時，會退回以選取範圍為基礎的複製方式。按鈕以 DOM API 建立，而非內嵌 HTML。

## Tabs 與 CodeGroup

`Tabs` 與 `CodeGroup` 會輸出語意化的 ARIA 標記，並在公開文件頁面 hydration 後具備互動能力：

- `role="tablist"`、`role="tab"` 按鈕與 `role="tabpanel"` 面板，搭配 `aria-selected`、`aria-controls` 與 `aria-labelledby`。
- 鍵盤操作：`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown` 在分頁間移動，`Home`/`End` 跳到第一個/最後一個，`Enter`/`Space` 啟用。
- `CodeGroup` 會以 `lolobase:code-group-language` 為鍵，把你的偏好語言記在 `localStorage`；在一個區塊選擇 Python 後，同一頁所有其他 `CodeGroup` 都會同步切換，下次造訪也會還原。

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

<CodeGroup title="HTTP client 範例">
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

<Callout type="tip" title="撰寫提示">
每個 `Tab` 內放一個程式碼區塊，並替區塊加上語言或 `title`。`CodeGroup` 會用區塊語言建立分頁標籤，並同步讀者的偏好。
</Callout>

## 公開頁面的 Mermaid

在公開 `/w/*` 頁面，Mermaid fence 會在伺服器渲染的預留位置之後於瀏覽器端 hydration：

- Mermaid 以 `MERMAID_INIT_OPTIONS` 初始化（`securityLevel: 'strict'`、`htmlLabels: false`）。
- 產生的 SVG 視為不受信任：先解析、以嚴格的 SVG allowlist（`hardenSvgElement`）強化，最後才插入文件。
- 渲染失敗的圖表會顯示無障礙的錯誤訊息，不會破壞頁面其他部分。

```mermaid
flowchart LR
  A[Markdown] --> B[Server render]
  B --> C{Client enhancer}
  C --> D[Copy button]
  C --> E[Tabs / CodeGroup]
  C --> F[Mermaid + SVG hardening]
```

## 安全性說明

- Markdown 輸出不會產生內嵌 `<script>`；所有增強功能都來自 CSP `script-src 'self'` 政策下的應用程式模組。
- Sanitizer allowlist 只接受上述 Shiki/fence 屬性：CSS 自訂屬性僅限十六進位顏色，`data-*` 值也會驗證（語言 token、標亮行號清單、長度受限的標題）。
- Fence 標題與分頁標籤都是轉義後的文字，絕不會被當成 HTML。

## 相關文件

- [公開混合搜尋](./public-search.md)
- [自架示範資料種子](./self-hosted-demo.md)
