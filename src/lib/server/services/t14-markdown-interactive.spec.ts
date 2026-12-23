import { describe, expect, it } from 'vitest';
import { Parser } from 'htmlparser2';
import { processMarkdownContent } from './content-pipeline.js';
import { sanitizeRenderedHtml } from '../security/sanitizer.js';

function render(markdown: string): string {
	return processMarkdownContent(markdown, {
		publicDocs: true,
		workspaceSlug: 'docs',
		includeChunks: false
	}).html;
}

/** Parse real tags/attributes so escaped inert text is not mistaken for markup. */
function collectHtmlTagNames(html: string): { tagNames: string[]; attributeNames: string[] } {
	const tagNames: string[] = [];
	const attributeNames: string[] = [];
	const parser = new Parser({
		onopentag: (name, attributes) => {
			tagNames.push(name.toLowerCase());
			attributeNames.push(...Object.keys(attributes).map((key) => key.toLowerCase()));
		}
	});
	parser.write(html);
	parser.end();
	return { tagNames, attributeNames };
}

describe('T-20261223-14 interactive markdown markup', () => {
	it('renders Tabs/Tab as semantic panels without duplicating label strips', () => {
		const html = render(
			[
				'<Tabs labels="JavaScript,Python">',
				'<Tab title="JavaScript">JS pane</Tab>',
				'<Tab title="Python">PY pane</Tab>',
				'</Tabs>'
			].join('\n')
		);
		expect(html).toContain('data-mdx-tabs="true"');
		expect(html).toContain('role="tabpanel"');
		expect(html).toContain('data-mdx-tab-label="JavaScript"');
		expect(html).toContain('data-mdx-tab-label="Python"');
		// Panels own the labels; the static no-JS strip is not duplicated.
		expect(html).not.toContain('mdx-tabs-labels');
		expect(html).toContain('JS pane');
		expect(html).toContain('PY pane');
	});

	it('keeps the static label strip for label-only Tabs without panels', () => {
		const html = render('<Tabs labels="JavaScript,Python">tab body</Tabs>');
		expect(html).toContain('mdx-tabs-labels');
		expect(html).toContain('mdx-tab-label');
		expect(html).toContain('data-mdx-tabs="true"');
	});

	it('renders CodeGroup hooks around server-highlighted code blocks', () => {
		const html = render(
			['<CodeGroup title="Install">', '```bash', 'npm install', '```', '', '```python', 'pip install', '```', '</CodeGroup>'].join(
				'\n'
			)
		);
		expect(html).toContain('data-mdx-code-group="true"');
		expect(html).toContain('data-mdx-code-group-title="Install"');
		expect(html).toContain('data-code-block="true"');
		expect(html).toContain('data-language="bash"');
		expect(html).toContain('data-language="python"');
		expect(html).toContain('shiki');
	});

	it('strips malicious MDX props and raw HTML injection attempts', () => {
		const html = render(
			[
				'<Tabs labels="<img src=x onerror=alert(1)>">',
				'<Tab title="&quot;><script>alert(2)</script>">tab body</Tab>',
				'</Tabs>',
				'',
				'<CodeGroup title="<svg onload=alert(3)>">',
				'<pre><code>echo ok</code></pre>',
				'</CodeGroup>',
				'',
				'<img src=x onerror="alert(4)">',
				'<script>alert(5)</script>',
				'<iframe src="javascript:alert(6)"></iframe>'
			].join('\n')
		);
		const { attributeNames, tagNames } = collectHtmlTagNames(html);
		expect(tagNames).not.toContain('script');
		expect(tagNames).not.toContain('iframe');
		expect(tagNames).not.toContain('svg');
		expect(attributeNames.filter((name) => name.startsWith('on'))).toEqual([]);
		expect(html).not.toContain('<script');
		expect(html).not.toContain('javascript:');
		expect(html).not.toContain('<iframe');
		expect(html).not.toContain('<svg onload');
	});

	it('keeps public Mermaid blocks encoded and hydratable', () => {
		const html = render(['```mermaid', 'flowchart LR', '  A --> B', '```'].join('\n'));
		expect(html).toContain('data-diagram-type="mermaid"');
		expect(html).toMatch(/data-diagram-source="[A-Za-z0-9+/=]+"/);
		expect(html).not.toContain('<script');
		expect(html).not.toMatch(/\son[a-z]+\s*=/i);
	});

	it('allows only the strict ARIA/data attribute allowlist through the sanitizer', () => {
		const sanitized = sanitizeRenderedHtml(
			[
				'<div class="mdx-tabs" data-mdx-tabs="true" role="tablist" onclick="alert(1)">ok</div>',
				'<div data-mdx-tabs="false" data-mdx-tab-label="Java&nbsp;Script">bad flag</div>',
				'<div data-mdx-code-group="true" data-mdx-code-group-title="Install">group</div>',
				'<div role="dialog" data-mdx-code-group="yes">bad role</div>',
				`<div data-mdx-tab-label="${'x'.repeat(400)}">long</div>`,
				'<div data-mdx-tab-label="line\nbreak\u0000label">control</div>'
			].join('')
		);
		expect(sanitized).toContain('role="tablist"');
		expect(sanitized).toContain('data-mdx-tabs="true"');
		expect(sanitized).not.toContain('data-mdx-tabs="false"');
		expect(sanitized).toContain('data-mdx-code-group="true"');
		expect(sanitized).toContain('data-mdx-code-group-title="Install"');
		expect(sanitized).not.toContain('role="dialog"');
		expect(sanitized).not.toContain('data-mdx-code-group="yes"');
		expect(sanitized).not.toContain('onclick');
		expect(sanitized).toContain('data-mdx-tab-label="Java Script"');
		expect(sanitized).toContain('data-mdx-tab-label="line break label"');
		const labels = [...sanitized.matchAll(/data-mdx-tab-label="([^"]*)"/g)].map(
			(match) => match[1]!
		);
		expect(labels.every((label) => label.length <= 200)).toBe(true);
	});
});
