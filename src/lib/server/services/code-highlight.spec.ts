import { beforeEach, describe, expect, it } from 'vitest';
import {
	CODE_BLOCK_THEMES,
	MAX_RENDER_LINES,
	normalizeCodeLanguage,
	parseCodeFenceMeta,
	renderHighlightedCodeBlock,
	resetCodeHighlightCacheForTests
} from './code-highlight.js';

describe('code fence meta parsing', () => {
	beforeEach(() => {
		resetCodeHighlightCacheForTests();
	});

	it('parses title, highlight ranges and boolean flags', () => {
		const meta = parseCodeFenceMeta(
			'title="src/index.ts" {1,3-5} showLineNumbers diff wrap expandable'
		);
		expect(meta).toEqual({
			title: 'src/index.ts',
			highlightedLines: [1, 3, 4, 5],
			showLineNumbers: true,
			diff: true,
			wrap: true,
			expandable: true
		});
	});

	it('supports filename= as a title alias and first title wins', () => {
		expect(parseCodeFenceMeta('filename="app.py"').title).toBe('app.py');
		expect(parseCodeFenceMeta("title='a.ts' title=\"b.ts\"").title).toBe('a.ts');
		expect(parseCodeFenceMeta('title="a.ts" filename="b.ts"').title).toBe('a.ts');
	});

	it('supports explicit boolean values and ignores unknown tokens', () => {
		const meta = parseCodeFenceMeta('showLineNumbers=false diff=true wrap=no expandable=1 somethingElse');
		expect(meta.showLineNumbers).toBe(false);
		expect(meta.diff).toBe(true);
		expect(meta.wrap).toBe(false);
		expect(meta.expandable).toBe(true);
	});

	it('merges multiple range groups and normalizes overlapping ranges', () => {
		expect(parseCodeFenceMeta('{5-7} {1,5}').highlightedLines).toEqual([1, 5, 6, 7]);
	});

	it('ignores invalid, reversed, negative and oversized ranges', () => {
		// A group containing non-numeric text is ignored entirely.
		expect(parseCodeFenceMeta('{1,<script>alert(1)</script>}').highlightedLines).toEqual([]);
		// 0 and -1 are invalid, 5-3 is reversed, and unsafe integers are dropped.
		expect(parseCodeFenceMeta('{0,-1,5-3,2-999999999999999999999}').highlightedLines).toEqual(
			[]
		);
		// Valid but huge ranges are bounded to the line cap.
		const meta = parseCodeFenceMeta('{2-6000}');
		expect(meta.highlightedLines[0]).toBe(2);
		expect(meta.highlightedLines.length).toBe(5000);
	});

	it('keeps zh-TW titles intact and strips control characters', () => {
		const meta = parseCodeFenceMeta('title="安裝指南\u0000 \u001b[31m"');
		expect(meta.title).toBe('安裝指南 [31m');
	});

	it('caps title length and meta input length', () => {
		expect(parseCodeFenceMeta(`title="${'a'.repeat(500)}"`).title.length).toBe(200);
		expect(parseCodeFenceMeta(`title="${'b'.repeat(10_000)}"`).title.length).toBe(200);
	});

	it('returns empty metadata for missing meta', () => {
		expect(parseCodeFenceMeta(null)).toEqual({
			title: '',
			highlightedLines: [],
			showLineNumbers: false,
			diff: false,
			wrap: false,
			expandable: false
		});
	});
});

describe('code language normalization', () => {
	it('resolves common aliases and rejects unsafe tokens', () => {
		expect(normalizeCodeLanguage('ts')).toBe('typescript');
		expect(normalizeCodeLanguage('JS')).toBe('javascript');
		expect(normalizeCodeLanguage('sh')).toBe('bash');
		expect(normalizeCodeLanguage('c++')).toBe('cpp');
		expect(normalizeCodeLanguage('c#')).toBe('csharp');
		expect(normalizeCodeLanguage('golang')).toBe('go');
		expect(normalizeCodeLanguage('yml')).toBe('yaml');
		expect(normalizeCodeLanguage('text')).toBe('');
		expect(normalizeCodeLanguage('"><script>')).toBe('');
		expect(normalizeCodeLanguage('a'.repeat(64))).toBe('');
	});
});

describe('server-side Shiki code block rendering', () => {
	beforeEach(() => {
		resetCodeHighlightCacheForTests();
	});

	it('highlights known languages with dual light/dark theme CSS variables', () => {
		const html = renderHighlightedCodeBlock('const answer: number = 42;', 'ts');
		expect(html).toContain('class="shiki shiki-themes code-block-pre"');
		expect(html).toContain('data-themes="github-light github-dark"');
		expect(html).toContain('data-language="typescript"');
		expect(html).toContain('--shiki-light-bg:');
		expect(html).toContain('--shiki-dark-bg:');
		expect(html).toContain('<span class="line" data-line="1">');
		expect(html).toMatch(
			/<span style="--shiki-light:#[0-9A-F]{3,8};--shiki-dark:#[0-9A-F]{3,8}">const<\/span>/i
		);
		// No Shiki theme classes leak theme-independent inline colors outside variables.
		expect(html).not.toMatch(/style="[^"]*(?:^|;)color:/);
	});

	it('uses the configured dual themes', () => {
		expect(CODE_BLOCK_THEMES).toEqual({ light: 'github-light', dark: 'github-dark' });
	});

	it('falls back to escaped plain text for unknown languages', () => {
		const html = renderHighlightedCodeBlock(
			'<script>alert("x")</script>',
			'not-a-real-language'
		);
		expect(html).toContain('&lt;script&gt;alert("x")&lt;/script&gt;');
		expect(html).not.toContain('<script>');
		expect(html).toContain('data-language="not-a-real-language"');
		// Unknown languages fall back to plain line spans (no token spans).
		expect(html).not.toMatch(/<span style="--shiki/);
	});

	it('escapes code content for plain languages', () => {
		const html = renderHighlightedCodeBlock('<img src=x onerror=alert(1)>', 'text');
		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
		expect(html).not.toContain('<img');
	});

	it('renders a safe title header and rejects attribute injection', () => {
		const html = renderHighlightedCodeBlock(
			'const x = 1;',
			'js',
			'title="</span><img src=x onerror=alert(1)>"'
		);
		expect(html).toContain('class="code-block-header"');
		expect(html).toContain('class="code-block-title"');
		expect(html).not.toContain('<img');
		expect(html).not.toContain('" onerror="');
		expect(html).toContain(
			'data-title="&lt;/span&gt;&lt;img src=x onerror=alert(1)&gt;"'
		);
	});

	it('renders zh-TW and English titles', () => {
		expect(renderHighlightedCodeBlock('x', 'ts', 'title="安裝指南"')).toContain(
			'<span class="code-block-title">安裝指南</span>'
		);
		expect(renderHighlightedCodeBlock('x', 'ts', 'title="Install guide"')).toContain(
			'<span class="code-block-title">Install guide</span>'
		);
	});

	it('marks highlighted line ranges with data attributes and classes', () => {
		const html = renderHighlightedCodeBlock('a\nb\nc\nd\ne', 'text', '{1,3-5}');
		expect(html).toContain('data-highlighted-lines="1,3,4,5"');
		expect(html).toContain('<span class="line highlighted" data-line="1">');
		expect(html).toContain('<span class="line" data-line="2">');
		expect(html).toContain('<span class="line highlighted" data-line="3">');
		expect(html).toContain('<span class="line highlighted" data-line="5">');
	});

	it('adds line numbers and per-line data attributes', () => {
		const html = renderHighlightedCodeBlock('a\nb', 'ts', 'showLineNumbers');
		expect(html).toContain('data-line-numbers="true"');
		expect(html).toContain('class="shiki shiki-themes code-block-pre line-numbers"');
		expect(html).toContain('data-line="1"');
		expect(html).toContain('data-line="2"');
	});

	it('marks diff additions and removals', () => {
		const html = renderHighlightedCodeBlock('+added\n-removed\n unchanged', 'diff', 'diff');
		expect(html).toContain('data-diff="true"');
		expect(html).toContain('class="line diff-add" data-line="1"');
		expect(html).toContain('class="line diff-remove" data-line="2"');
		expect(html).toContain('class="line" data-line="3"');
	});

	it('emits wrap and expandable structure', () => {
		const wrapHtml = renderHighlightedCodeBlock('a', 'ts', 'wrap');
		expect(wrapHtml).toContain('data-wrap="true"');
		expect(wrapHtml).toContain('wrap-lines');
		const expandable = renderHighlightedCodeBlock('a\nb', 'ts', 'expandable title="index.ts"');
		expect(expandable).toContain('data-expandable="true"');
		expect(expandable).toContain('<details class="code-block-details">');
		expect(expandable).toContain('<summary class="code-block-summary">');
		expect(expandable).toContain('<span class="code-block-title">index.ts</span>');
	});

	it('preserves blank lines and line count', () => {
		const html = renderHighlightedCodeBlock('a\n\nb', 'text');
		expect(html.match(/data-line="/g)?.length).toBe(3);
		expect(html).toContain('<span class="line" data-line="2">\n</span>');
	});

	it('falls back to a plain block for oversized line counts', () => {
		const code = Array.from({ length: MAX_RENDER_LINES + 1 }, () => 'x').join('\n');
		const html = renderHighlightedCodeBlock(code, 'ts');
		expect(html).not.toContain('data-line=');
		expect(html).toContain('<pre class="code-block-pre"><code class="language-typescript">');
	});
});
