import { describe, expect, it } from 'vitest';
import { processMarkdownContent } from './content-pipeline.js';

const ZH_TW_DOC = `---
title: Lolobase 開發者文件
description: 繁體中文與 English 混合文件
tags: [docs, zh-TW]
---

# Lolobase 開發者文件

歡迎閱讀 [[guides/install|安裝指南]] 與 [[api/reference|API 參考]]。

<Callout type="warning" title="注意" icon="!">
請先閱讀 **快速開始**，再查看 [官方文件](https://docs.example/guide)。
</Callout>

## 快速開始

Inline math $E = mc^2$ and display math:

$$\\sqrt{\\pi} = \\frac{1}{2}$$

<Steps>
<Step title="第一步">安裝相依套件</Step>
<Step title="第二個步驟">設定環境變數</Step>
</Steps>

## 安裝與設定

\`\`\`ts
const answer = 42;
\`\`\`

\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`

<Tabs labels="JavaScript,Python">
<Tab label="JavaScript">JS pane</Tab>
<Tab label="Python">PY pane</Tab>
</Tabs>

<CodeGroup title="Shell">
<pre><code>echo ok</code></pre>
</CodeGroup>

<CardGroup>
<Card title="安裝指南" href="/guides/install" icon="📘">完整安裝步驟</Card>
<Card title="外部連結" href="https://example.com" />
</CardGroup>

<Accordion title="常見問題">
<AccordionItem title="如何部署？">使用 Docker Compose。</AccordionItem>
</Accordion>

<Snippet name="shared-note" />

![架構圖](/_api/assets/11111111-1111-4111-8111-111111111111)

## API Reference

### Authentication

Request example with [reference](/api/reference#authentication) and ![diagram](/w/docs-assets/_assets/22222222-2222-4222-8222-222222222222?v=1#top).
`;

const EN_DOC = `# Developer Guide

English content with [[guides/install|Install guide]] and [API](/api/reference).

## Getting Started

<Callout type="success" title="Ready">Follow the steps.</Callout>

### Configuration

\`\`\`json
{"enabled": true}
\`\`\`

## API Reference

See [Authentication](/api/reference#authentication).
`;

describe('F1 unified remark/rehype content pipeline', () => {
	it('produces consistent HTML, plain Markdown, chunks, TOC and asset refs for zh-TW/English', () => {
		const options = {
			publicDocs: true,
			workspaceSlug: 'docs-assets',
			siteOrigin: 'https://docs.example',
			snippets: {
				'shared-note': 'Shared **snippet** body with [[guides/install|安裝]].'
			}
		};
		const result = processMarkdownContent(ZH_TW_DOC, options);
		expect(result.complexityError).toBeUndefined();
		expect(result.frontmatter.title).toBe('Lolobase 開發者文件');
		expect(result.html).toContain('mdx-callout');
		expect(result.html).toContain('mdx-steps');
		expect(result.html).toContain('mdx-step');
		expect(result.html).toContain('mdx-tabs');
		expect(result.html).toContain('mdx-tab');
		expect(result.html).toContain('mdx-code-group');
		expect(result.html).toContain('mdx-card-group');
		expect(result.html).toContain('mdx-card');
		expect(result.html).toContain('mdx-accordion');
		expect(result.html).toContain('mdx-accordion-body');
		expect(result.html).toContain('Shared <strong>snippet</strong> body');
		expect(result.html).toContain('wiki-katex-inline');
		expect(result.html).toContain('wiki-katex-display');
		expect(result.html).toContain('wiki-mermaid');
		expect(result.html).not.toContain('data-mdx-placeholder');

		// TOC and heading audit IDs match rendered HTML and are deterministic.
		expect(result.toc.length).toBeGreaterThanOrEqual(4);
		for (const item of result.toc) {
			expect(result.html).toContain(`id="${item.id}"`);
			expect(result.html).toContain(`>${item.text.split(' ')[0]}`);
		}
		expect(result.toc.some((item) => item.text.includes('快速開始'))).toBe(true);
		expect(result.toc.some((item) => item.text.includes('API Reference'))).toBe(true);
		expect(result.toc.some((item) => item.text.includes('Authentication'))).toBe(true);

		// Chunk anchors are consistent with rendered heading anchors.
		const headingIds = new Set(result.headings.map((heading) => heading.id));
		for (const chunk of result.chunks) {
			if (chunk.anchor) expect(headingIds.has(chunk.anchor)).toBe(true);
		}
		expect(result.chunks.some((chunk) => chunk.anchor === 'authentication')).toBe(true);
		expect(result.chunks.some((chunk) => chunk.content.includes('安裝相依套件'))).toBe(true);

		// Link graph and referenced asset UUIDs come from the same pass.
		expect(result.links.some((link) => link.kind === 'internal' && link.targetPath === 'guides/install')).toBe(true);
		expect(result.links.some((link) => link.kind === 'external' && link.href === 'https://example.com')).toBe(true);
		expect(result.assetIds.sort()).toEqual([
			'11111111-1111-4111-8111-111111111111',
			'22222222-2222-4222-8222-222222222222'
		]);
		expect(result.html).toContain(
			'src="/w/docs-assets/_assets/11111111-1111-4111-8111-111111111111"'
		);
		expect(result.html).toContain(
			'src="/w/docs-assets/_assets/22222222-2222-4222-8222-222222222222?v=1#top"'
		);

		// Idempotent deterministic output and plain Markdown normalization.
		const second = processMarkdownContent(ZH_TW_DOC, options);
		expect(second).toEqual(result);
		expect(result.markdown).toContain('# Lolobase 開發者文件');
		expect(result.markdown).toContain('[安裝指南](/w/docs-assets/guides/install)');
		expect(result.markdown).not.toContain('---\ntitle: Lolobase');

		const english = processMarkdownContent(EN_DOC);
		expect(english.html).toContain('id="developer-guide"');
		expect(english.html).toContain('mdx-callout');
		expect(english.toc.map((item) => item.id)).toEqual([
			'getting-started',
			'configuration',
			'api-reference'
		]);

		expect({
			toc: result.toc,
			headings: result.headings,
			chunks: result.chunks.map((chunk) => ({ ...chunk })),
			links: result.links,
			assetIds: result.assetIds,
			markdown: result.markdown
		}).toMatchSnapshot();

		expect(result.html).toMatchSnapshot('zh-tw-html');
		expect(english.html).toMatchSnapshot('en-html');
	});

	it('produces clean plain Markdown with snippets resolved, unsafe HTML stripped and links rewritten', () => {
		const raw = [
			'# Clean Output',
			'',
			'{{snippet:install}}',
			'',
			'<Snippet name="install" />',
			'',
			'<script>alert(1)</script>',
			'',
			'<img src="x" onerror="alert(2)">',
			'',
			'[[guide/install|Install Guide]]',
			'',
			'![asset](/_api/assets/11111111-1111-4111-8111-111111111111)'
		].join('\n');
		const result = processMarkdownContent(raw, {
			publicDocs: true,
			workspaceSlug: 'docs',
			siteOrigin: 'https://docs.example',
			snippets: {
				install: 'INSTALL_SNIPPET **markdown** [[guide/start|Start]]'
			}
		});
		expect(result.complexityError).toBeUndefined();
		expect(result.markdown).toContain(
			'INSTALL_SNIPPET **markdown** [Start](/w/docs/guide/start)'
		);
		expect(result.markdown).toContain('[Install Guide](/w/docs/guide/install)');
		expect(result.markdown).toContain(
			'![asset](/w/docs/_assets/11111111-1111-4111-8111-111111111111)'
		);
		expect(result.markdown).not.toContain('<script');
		expect(result.markdown).not.toContain('onerror');
		expect(result.markdown).not.toContain('<Snippet');
		expect(result.markdown).not.toContain('<img');
		expect(result.markdown).not.toContain('alert(1)');
	});

	it('highlights fenced code server-side with dual themes and all fence metadata', () => {
		const md = [
			'# Code Blocks',
			'',
			'```ts title="src/app.ts" {1,3-5} showLineNumbers',
			'const answer: number = 42;',
			'export default answer;',
			'```',
			'',
			'```bash diff wrap',
			'+echo added',
			'-echo removed',
			'```',
			'',
			'```json expandable title="資料.json"',
			'{"安裝": true}',
			'```'
		].join('\n');
		const result = processMarkdownContent(md, { publicDocs: true, workspaceSlug: 'docs' });
		expect(result.complexityError).toBeUndefined();
		expect(result.html).toContain('class="shiki shiki-themes code-block-pre line-numbers"');
		expect(result.html).toContain('data-highlighted-lines="1,3,4,5"');
		expect(result.html).toContain('--shiki-light:');
		expect(result.html).toContain('--shiki-dark:');
		expect(result.html).toContain('data-title="src/app.ts"');
		expect(result.html).toContain('data-title="資料.json"');
		expect(result.html).toContain('data-diff="true"');
		expect(result.html).toContain('data-wrap="true"');
		expect(result.html).toContain('data-expandable="true"');
		expect(result.html).toContain('diff-add');
		expect(result.html).toContain('diff-remove');
		expect(result.html).toContain('<details class="code-block-details">');
		expect(result.html).not.toContain('data-mdx-placeholder');
	});

	it('neutralizes XSS payloads in fence meta and code content', () => {
		const md = [
			'```html title="</span><img src=x onerror=alert(1)>" onclick="alert(2)" style="background:url(javascript:alert(3))"',
			'<script>alert(4)</script>',
			'```'
		].join('\n');
		const result = processMarkdownContent(md);
		expect(result.complexityError).toBeUndefined();
		expect(result.html).not.toContain('<script');
		expect(result.html).not.toContain('<img');
		// Attribute values are quoted/escaped; no real on* handler attribute survives.
		expect(result.html).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
		expect(result.html).not.toContain('javascript:');
		expect(result.html).toContain('&lt;');
		expect(result.html).toContain('&gt;');
		expect(result.html).toContain('&lt;/span&gt;&lt;img');
	});

	it('sanitizes malicious MDX props, unknown tags, scripts and dangerous protocols', () => {
		const malicious = [
			'# XSS Guard',
			'',
			'<Callout type="info" title="<script>alert(1)</script>" onclick="alert(2)">',
			'<img src="x" onerror="alert(3)">',
			'<script>alert(4)</script>',
			'</Callout>',
			'',
			'<CustomEvil onload="alert(5)">unknown body</CustomEvil>',
			'',
			'<Card href="javascript:alert(6)" title="Bad Link">bad card</Card>',
			'<Card href="data:text/html,<script>alert(7)</script>" title="Data Link">data card</Card>',
			'<Tabs labels="<img src=x onerror=alert(8)>">tab body</Tabs>',
			'<Accordion title="<svg onload=alert(9)>">body</Accordion>',
			'<iframe src="javascript:alert(10)"></iframe>',
			'',
			'<Snippet name="evil" />'
		].join('\n');
		const result = processMarkdownContent(malicious, {
			snippets: { evil: '<script>alert(11)</script>\n\n**safe bold**' }
		});
		expect(result.html).not.toContain('<script');
		expect(result.html).not.toContain('<iframe');
		expect(result.html).not.toMatch(/<[^>]+\son(?:click|error|load|focus|mouseover)\s*=/i);
		const htmlWithoutEscapedText = result.html.replace(/&lt;[\s\S]*?&gt;/g, '');
		expect(htmlWithoutEscapedText).not.toMatch(/\son\w+\s*=/i);
		expect(result.html).not.toContain('javascript:');
		expect(result.html).not.toContain('data:text/html');
		expect(result.html).toContain('&lt;script&gt;');
		expect(result.html).toContain('&lt;CustomEvil');
		expect(result.html).toContain('unknown body');
		expect(result.html).toContain('<strong>safe bold</strong>');
	});
});
