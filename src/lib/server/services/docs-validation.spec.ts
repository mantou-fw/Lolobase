import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	formatDocsValidationReport,
	getDocsValidationCacheStatsForTests,
	mapDocsFilePathToPagePath,
	parseDocFile,
	resetDocsValidationCacheForTests,
	validateDocsSet
} from './docs-validation.service.js';
import { renderMarkdownDocument } from './markdown.service.js';

const VALID_OPENAPI = `openapi: 3.0.3
info:
  title: Sample API
  version: 1.0.0
paths:
  /pets:
    get:
      summary: List pets
      responses:
        '200':
          description: OK
`;

const VALID_MANIFEST = JSON.stringify({
	name: 'Docs Site',
	navigation: { groups: [{ group: 'Guides', pages: ['guide', 'api/reference'] }] },
	openapi: {
		sources: {
			sample: { content: VALID_OPENAPI }
		}
	}
});

function validDocsFiles(): Array<{ path: string; content: string }> {
	return [
		{ path: 'docs/docs.json', content: VALID_MANIFEST },
		{
			path: 'docs/guide.md',
			content: [
				'---',
				'title: Guide',
				'description: Start here',
				'tags:',
				'  - guide',
				'visibility: public',
				'---',
				'# Guide',
				'',
				'See [API](api/reference.md), [[guides/start]], [existing](/w/default/existing/page) and [external](https://example.com/docs).'
			].join('\n')
		},
		{
			path: 'docs/api/reference.md',
			content: '---\ntitle: API Reference\ndescription: API docs\n---\n# API Reference\n\nBack to [Guide](../guide.md).'
		},
		{
			path: 'docs/guides/start.mdx',
			content: '---\ntitle: Start\ndescription: Getting started\n---\n# Start\n\n<Callout type="info">Safe MDX</Callout>'
		},
		{ path: 'docs/openapi.yaml', content: VALID_OPENAPI }
	];
}

describe('docs validation service and CLI', () => {
	it('validates a clean docs set including manifest, OpenAPI, links and frontmatter', () => {
		const result = validateDocsSet(validDocsFiles(), {
			docsRoot: 'docs',
			existingPagePaths: ['existing/page']
		});
		expect(result.ok).toBe(true);
		expect(result.errorCount).toBe(0);
		expect(result.issues).toEqual([]);
		expect(result.manifestPath).toBe('docs/docs.json');
		expect(result.openApiFiles).toEqual(['docs/openapi.yaml']);
		expect(mapDocsFilePathToPagePath('docs/guides/start.mdx', 'docs')).toBe('guides/start');
		const parsed = parseDocFile(
			'docs/guide.md',
			'---\ntitle: "Hello"\ndescription: Desc\n---\nBody'
		);
		expect(parsed.metadata).toMatchObject({
			title: 'Hello',
			description: 'Desc'
		});
	});

	it('reports dead internal links and malformed external URLs deterministically', () => {
		const files = [
			{
				path: 'docs/guide.md',
				content: [
					'# Guide',
					'',
					'[missing](missing.md)',
					'[[missing/page]]',
					'[bad external](https://)',
					'[unsupported ftp](ftp://example.com/file)',
					'[bad mailto](mailto:)',
					'[ok](https://example.com/ok)',
					'`[not a link](ignored.md)`'
				].join('\n')
			}
		];
		const first = validateDocsSet(files, { docsRoot: 'docs' });
		const second = validateDocsSet(files, { docsRoot: 'docs' });
		expect(first.ok).toBe(false);
		expect(first.issues.some((item) => item.code === 'dead_link' && item.message.includes('missing.md'))).toBe(true);
		expect(first.issues.some((item) => item.code === 'dead_link' && item.message.includes('missing/page'))).toBe(true);
		expect(first.issues.filter((item) => item.code === 'invalid_link')).toHaveLength(2);
		expect(first.issues.some((item) => item.message.includes('ignored.md'))).toBe(false);
		expect(first.issues.some((item) => item.path === 'docs/guide.md' && item.line === 3)).toBe(true);
		expect(formatDocsValidationReport(first, 'json')).toBe(
			formatDocsValidationReport(second, 'json')
		);
		expect(formatDocsValidationReport(first, 'text')).toContain(
			'docs validation: FAIL'
		);
	});

	it('rejects invalid frontmatter, duplicates, unsafe paths, invalid manifest and OpenAPI', () => {
		const files = [
			{ path: '../escape.md', content: '# Escape' },
			{
				path: 'docs/docs.json',
				content: JSON.stringify({ branding: { colors: { primary: 'bad' } } })
			},
			{ path: 'docs/bad-yaml.md', content: '---\ntitle: [broken\n---\n# Bad' },
			{ path: 'docs/missing-title.md', content: 'No heading or title here.' },
			{
				path: 'docs/bad-frontmatter.md',
				content: '---\ntitle: ""\ndescription: 123\ntags: {}\n---\n# Bad'
			},
			{ path: 'docs/guide.md', content: '---\ntitle: Guide\n---\n# Guide' },
			{ path: 'docs/Guide.mdx', content: '---\ntitle: Guide 2\n---\n# Guide 2' },
			{ path: 'docs/openapi.json', content: '{"openapi":"2.0","info":{},"paths":{}}' },
			{
				path: 'docs/manifest-openapi.md',
				content: '---\ntitle: Manifest OpenAPI\n---\n# Manifest OpenAPI'
			}
		];
		const result = validateDocsSet(files, { docsRoot: 'docs' });
		expect(result.ok).toBe(false);
		const codes = new Set(result.issues.map((item) => item.code));
		expect(codes.has('invalid_path')).toBe(true);
		expect(codes.has('invalid_manifest')).toBe(true);
		expect(codes.has('invalid_openapi')).toBe(true);
		expect(codes.has('invalid_frontmatter')).toBe(true);
		expect(codes.has('duplicate_page_path')).toBe(true);
		expect(
			result.issues.filter(
				(item) => item.path === 'docs/bad-frontmatter.md' && item.code === 'invalid_frontmatter'
			).length
		).toBeGreaterThanOrEqual(2);
	});

	it('validates object and string OpenAPI content in docs.json manifests and rejects Swagger 2.0 objects', () => {
		const swaggerObject = { openapi: '2.0', info: { title: 'Old', version: '1' }, paths: {} };
		const invalidObject = { foo: 'bar' };
		const validObject = {
			openapi: '3.0.3',
			info: { title: 'Object API', version: '1.0.0' },
			paths: {}
		};
		const manifest = (openapi: Record<string, unknown>) =>
			JSON.stringify({
				name: 'Manifest OpenAPI Tests',
				openapi
			});
		const swaggerContent = validateDocsSet(
			[
				{
					path: 'docs/docs.json',
					content: manifest({ content: swaggerObject })
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(swaggerContent.ok).toBe(false);
		expect(swaggerContent.issues.some((item) => item.code === 'invalid_openapi')).toBe(true);

		const swaggerSource = validateDocsSet(
			[
				{
					path: 'docs/docs.json',
					content: manifest({
						sources: { legacy: { content: swaggerObject } }
					})
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(swaggerSource.ok).toBe(false);
		expect(swaggerSource.issues.some((item) => item.code === 'invalid_openapi')).toBe(true);

		const invalidObjectResult = validateDocsSet(
			[
				{
					path: 'docs/docs.json',
					content: manifest({ content: invalidObject })
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(invalidObjectResult.ok).toBe(false);
		expect(invalidObjectResult.issues.some((item) => item.code === 'invalid_openapi')).toBe(true);

		const validObjectResult = validateDocsSet(
			[
				{
					path: 'docs/docs.json',
					content: manifest({
						content: validObject,
						sources: { sample: { content: validObject } }
					})
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(validObjectResult.ok).toBe(true);
		expect(validObjectResult.issues).toEqual([]);

		const validStringResult = validateDocsSet(
			[
				{
					path: 'docs/docs.json',
					content: manifest({
						content: VALID_OPENAPI,
						sources: { sample: { content: VALID_OPENAPI } }
					})
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(validStringResult.ok).toBe(true);
	});

	it('covers reference links, HTML href anchors, docsRoot skipping, manifest ghost pages, and full OpenAPI sniffing', () => {
		const outsideRoot = validateDocsSet(
			[
				{
					path: 'README.md',
					content: '---\ntitle: [broken\n---\n# Readme\n'
				},
				{
					path: 'docs/guide.md',
					content: '---\ntitle: Guide\n---\n# Guide\n\n[Ok](#guide)\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(outsideRoot.ok).toBe(true);
		expect(outsideRoot.issues).toEqual([]);

		const linkGaps = validateDocsSet(
			[
				{
					path: 'docs/guide.md',
					content: [
						'# Guide',
						'',
						'[Reference][missing-ref]',
						'[Anchor](#no-such-heading)',
						'[Valid anchor](#guide)',
						'<a href="docs/missing-html.md">HTML</a>',
						'',
						'[missing-ref]: api/ghost.md'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(linkGaps.ok).toBe(false);
		expect(
			linkGaps.issues.filter(
				(item) => item.code === 'dead_link' && item.path === 'docs/guide.md'
			).length
		).toBe(3);
		expect(linkGaps.issues.some((item) => item.message.includes('api/ghost.md'))).toBe(true);
		expect(linkGaps.issues.some((item) => item.message.includes('no-such-heading'))).toBe(true);
		expect(linkGaps.issues.some((item) => item.message.includes('docs/missing-html.md'))).toBe(true);
		expect(linkGaps.issues.some((item) => item.message.includes('#guide'))).toBe(false);

		const ghostManifest = validateDocsSet(
			[
				{
					path: 'docs/docs.json',
					content: JSON.stringify({
						name: 'Ghosts',
						navigation: { groups: [{ group: 'Guides', pages: ['guide', 'ghost/page'] }] },
						openapi: { page: 'ghost/openapi' }
					})
				},
				{ path: 'docs/guide.md', content: '# Guide' }
			],
			{ docsRoot: 'docs' }
		);
		expect(ghostManifest.ok).toBe(false);
		expect(
			ghostManifest.issues.filter(
				(item) => item.code === 'invalid_manifest' && item.path === 'docs/docs.json'
			).length
		).toBeGreaterThanOrEqual(2);

		const longSniff = validateDocsSet(
			[
				{
					path: 'docs/api/spec.yaml',
					content: `${'# padding line\n'.repeat(500)}openapi: 2.0\ninfo:\n  title: Bad\n  version: 1\npaths: {}\n`
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(longSniff.ok).toBe(false);
		expect(
			longSniff.issues.some(
				(item) => item.path === 'docs/api/spec.yaml' && item.code === 'invalid_openapi'
			)
		).toBe(true);
	});

	it('matches renderer code-fence/setext/entity-anchor/HTML-id behavior and avoids fixture false positives', () => {
		const codeFixture = validateDocsSet(
			[
				{
					path: 'docs/guide.md',
					content: [
						'# Guide',
						'',
						'~~~md',
						'[tilde dead](missing-tilde.md)',
						'~~~',
						'',
						'````md',
						'```',
						'[nested dead](missing-nested.md)',
						'```',
						'````',
						'',
						'    [indented dead](missing-indented.md)',
						'',
						'Inline `[code dead](missing-inline.md)` is safe.'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(codeFixture.ok).toBe(true);
		expect(codeFixture.issues).toEqual([]);

		const setext = parseDocFile(
			'docs/setext.md',
			'Guide\n=====\n\nSub Title\n---\n\n[Sub](#sub-title)\n'
		);
		expect(setext.metadata?.title).toBe('Guide');
		const setextLinks = validateDocsSet(
			[
				{
					path: 'docs/setext.md',
					content:
						'Guide\n=====\n\nSub Title\n---\n\n[Good](#sub-title) [Bad](#no-such-heading)\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(setextLinks.issues.some((item) => item.message.includes('#sub-title'))).toBe(false);
		expect(setextLinks.issues.some((item) => item.message.includes('#no-such-heading'))).toBe(true);

		const entityAnchors = validateDocsSet(
			[
				{
					path: 'docs/entity.md',
					content:
						'# A & B\n\n[Renderer slug](#a-amp-b) [Raw slug](#a-b)\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(entityAnchors.issues.some((item) => item.message.includes('#a-amp-b'))).toBe(false);
		expect(entityAnchors.issues.some((item) => item.message.includes('#a-b'))).toBe(true);

		const explicitId = validateDocsSet(
			[
				{
					path: 'docs/html-heading.md',
					content:
						'# Overview\n\n<h2 id="custom-anchor">Custom Heading</h2>\n\n[Good](#custom-anchor) [Bad](#custom-missing)\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(explicitId.issues.some((item) => item.message.includes('#custom-anchor'))).toBe(false);
		expect(explicitId.issues.some((item) => item.message.includes('#custom-missing'))).toBe(true);

		const blockquoteRef = validateDocsSet(
			[
				{
					path: 'docs/quote-ref.md',
					content: '# Quote\n\n> [quoted][ref]\n>\n> [ref]: missing-blockquote.md\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(blockquoteRef.ok).toBe(false);
		expect(blockquoteRef.issues.some((item) => item.message.includes('missing-blockquote.md'))).toBe(true);

		const fixtures = validateDocsSet(
			[
				{
					path: 'docs/api/fixture.json',
					content: JSON.stringify({ title: 'OpenAPI fixture example', data: [1, 2, 3] })
				},
				{
					path: 'docs/api/legacy.json',
					content: JSON.stringify({ openapi: '2.0', info: {}, paths: {} })
				},
				{
					path: 'docs/api/valid.json',
					content: JSON.stringify({
						openapi: '3.0.3',
						info: { title: 'Valid', version: '1.0.0' },
						paths: {}
					})
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(
			fixtures.issues.some(
				(item) => item.path === 'docs/api/fixture.json' && item.code === 'invalid_openapi'
			)
		).toBe(false);
		expect(
			fixtures.issues.some(
				(item) => item.path === 'docs/api/legacy.json' && item.code === 'invalid_openapi'
			)
		).toBe(true);
		expect(
			fixtures.issues.some(
				(item) => item.path === 'docs/api/valid.json' && item.code === 'invalid_openapi'
			)
		).toBe(false);
	});

	it('matches renderer code/heading preprocessing, excludes frontmatter headings, and covers markdown low edge cases', () => {
		const codeLinks = validateDocsSet(
			[
				{
					path: 'docs/code.md',
					content: [
						'# Code',
						'',
						'- item',
						'    [dead list](missing-list-indent.md)',
						'',
						'Paragraph',
						'    [dead para](missing-para-indent.md)',
						'',
						'Text',
						'',
						'    [indented code](missing-indented-code.md)',
						'',
						'~~~',
						'[tilde code](missing-tilde.md)',
						'~~~',
						'',
						'````md',
						'```',
						'[nested code](missing-nested.md)',
						'```',
						'````',
						'',
						'> ```md',
						'> [bq code](missing-bq.md)',
						'> ```',
						'',
						'<pre><code>[html code](missing-html-pre.md)</code></pre>',
						'',
						'Inline `[inline code](missing-inline.md)` safe.'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const deadMessages = codeLinks.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		expect(deadMessages.some((message) => message.includes('missing-list-indent.md'))).toBe(true);
		expect(deadMessages.some((message) => message.includes('missing-para-indent.md'))).toBe(true);
		for (const masked of [
			'missing-indented-code.md',
			'missing-tilde.md',
			'missing-nested.md',
			'missing-bq.md',
			'missing-html-pre.md',
			'missing-inline.md'
		]) {
			expect(deadMessages.some((message) => message.includes(masked)), masked).toBe(false);
		}

		const headingFixtures = validateDocsSet(
			[
				{
					path: 'docs/wiki.md',
					content:
						'# See [[docs/page|Guide]] and [[other]]\n\n[Good](#see-guide-and-other) [Raw](#see-docspageguide-and-other)'
				},
				{
					path: 'docs/mdx.md',
					content: '# Hi <Callout>World</Callout>\n\n[Good](#hi) [Bad](#hi-world)'
				},
				{
					path: 'docs/math.md',
					content: '# Energy $E=mc^2$ here\n\n[Good](#energy-emc2-here) [Bad](#energy-math)'
				},
				{
					path: 'docs/inline.md',
					content: '# Use `foo` here\n\n[Good](#use-foo-here)'
				},
				{
					path: 'docs/dup.md',
					content: '# Same\n\n# Same\n\n[Good](#same-1)'
				},
				{
					path: 'docs/setext.md',
					content: 'Guide\n=====\n\nSub\n---\n\n[Good](#sub)'
				}
			],
			{ docsRoot: 'docs' }
		);
		for (const good of [
			'#see-guide-and-other',
			'#hi',
			'#energy-emc2-here',
			'#use-foo-here',
			'#same-1',
			'#sub'
		]) {
			expect(
				headingFixtures.issues.some((item) =>
					item.message.includes(`"${good}"`)
				),
				good
			).toBe(false);
		}
		for (const bad of [
			'#see-docspageguide-and-other',
			'#hi-world',
			'#energy-math'
		]) {
			expect(
				headingFixtures.issues.some((item) => item.message.includes(`"${bad}"`)),
				bad
			).toBe(true);
		}

		const frontmatterHeadings = validateDocsSet(
			[
				{
					path: 'docs/guide.md',
					content: [
						'# Guide',
						'',
						'[Real](other.md#real-heading) [Fake](other.md#fake) [Title](other.md#other-title)'
					].join('\n')
				},
				{
					path: 'docs/other.md',
					content: ['---', 'title: Other Title', '# Fake', '---', '# Real Heading'].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(
			frontmatterHeadings.issues.some((item) => item.message.includes('other.md#real-heading'))
		).toBe(false);
		expect(
			frontmatterHeadings.issues.some((item) => item.message.includes('other.md#fake'))
		).toBe(true);
		expect(
			frontmatterHeadings.issues.some((item) => item.message.includes('other.md#other-title'))
		).toBe(true);

		const explicitIds = validateDocsSet(
			[
				{
					path: 'docs/explicit.md',
					content:
						'# Heading\n\n<h2 data-id="fake-id">Fake</h2>\n<h2 id="real-id">Real</h2>\n\n[Real](#real-id) [Fake](#fake-id)'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(explicitIds.issues.some((item) => item.message.includes('#real-id'))).toBe(false);
		expect(explicitIds.issues.some((item) => item.message.includes('#fake-id'))).toBe(true);

		const linkEdgeCases = validateDocsSet(
			[
				{
					path: 'docs/links.md',
					content: [
						'# Links',
						'',
						'\\[escaped](missing-escaped.md)',
						'\\\\[double-escape](missing-double.md)',
						"[single title](missing-single.md 'Title')",
						'[![alt text](image.png)](missing-linked-image.md)',
						'![standalone image](image.png)',
						'[valid single title](links.md "Ok")'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const linkMessages = linkEdgeCases.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		expect(linkMessages.some((message) => message.includes('missing-escaped.md'))).toBe(false);
		expect(linkMessages.some((message) => message.includes('missing-double.md'))).toBe(true);
		expect(linkMessages.some((message) => message.includes('missing-single.md'))).toBe(true);
		expect(linkMessages.some((message) => message.includes('missing-linked-image.md'))).toBe(true);
		expect(linkMessages.some((message) => message.includes('image.png'))).toBe(false);

		const yamlSniffing = validateDocsSet(
			[
				{
					path: 'docs/api/nested.yaml',
					content: 'spec:\n  openapi: 3.0.3\n  info:\n    title: Nested\n    version: 1\n'
				},
				{
					path: 'docs/api/block.yaml',
					content: 'description: |\n  openapi: 3.0.3\n  info: blocked\n'
				},
				{
					path: 'docs/api/top-level.yaml',
					content: 'openapi: 2.0\ninfo:\n  title: Old\n  version: 1\npaths: {}\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(
			yamlSniffing.issues.some(
				(item) => item.path === 'docs/api/nested.yaml' && item.code === 'invalid_openapi'
			)
		).toBe(false);
		expect(
			yamlSniffing.issues.some(
				(item) => item.path === 'docs/api/block.yaml' && item.code === 'invalid_openapi'
			)
		).toBe(false);
		expect(
			yamlSniffing.issues.some(
				(item) => item.path === 'docs/api/top-level.yaml' && item.code === 'invalid_openapi'
			)
		).toBe(true);

		const h2Only = parseDocFile('docs/h2.md', '## Only Subheading\n\nBody');
		expect(h2Only.metadata).toBeNull();
		expect(h2Only.issues.some((item) => item.message.includes('top-level H1'))).toBe(true);
		const h1AfterH2 = parseDocFile('docs/h1.md', '## Subheading\n\n# Real Title\n\nBody');
		expect(h1AfterH2.metadata?.title).toBe('Real Title');
	});

	it('masks list/blockquote/MDX code, ignores HTML comments/data-href/quoted ids, and handles deep/budget limits', () => {
		const listCode = validateDocsSet(
			[
				{
					path: 'docs/list-code.md',
					content: [
						'# List Code',
						'',
						'- item',
						'',
						'  ```md',
						'  [list fence](missing-list-fence.md)',
						'  ```',
						'',
						'1. ordered',
						'',
						'   ~~~md',
						'   [ordered fence](missing-ordered-fence.md)',
						'   ~~~',
						'',
						'- outer',
						'  - inner',
						'',
						'    ```md',
						'    [nested fence](missing-nested-fence.md)',
						'    ```',
						'',
						'- indented',
						'',
						'      [list indented](missing-list-indented.md)',
						'      [more indented](missing-list-indented-2.md)',
						'',
						'- item',
						'    [continuation link](missing-list-continuation.md)',
						'',
						'Paragraph',
						'    [paragraph continuation](missing-para-continuation.md)'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const listDead = listCode.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		for (const masked of [
			'missing-list-fence.md',
			'missing-ordered-fence.md',
			'missing-nested-fence.md',
			'missing-list-indented.md',
			'missing-list-indented-2.md'
		]) {
			expect(listDead.some((message) => message.includes(masked)), masked).toBe(false);
		}
		expect(
			listDead.some((message) => message.includes('missing-list-continuation.md'))
		).toBe(true);
		expect(
			listDead.some((message) => message.includes('missing-para-continuation.md'))
		).toBe(true);

		const eofBlockquotes = validateDocsSet(
			[
				{
					path: 'docs/bq-fence-eof.md',
					content: '# BQ Fence\n\n> ```\n> [fence eof](missing-bq-eof.md)\n> ```\n'
				},
				{
					path: 'docs/bq-inline-eof.md',
					content: '# BQ Inline\n\n> `[inline eof](missing-bq-inline-eof.md)`\n'
				},
				{
					path: 'docs/bq-indent-eof.md',
					content: '# BQ Indent\n\n>     [indented eof](missing-bq-indent-eof.md)\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(eofBlockquotes.ok).toBe(true);
		expect(eofBlockquotes.issues).toEqual([]);

		const mdx = validateDocsSet(
			[
				{
					path: 'docs/mdx.md',
					content: [
						'# MDX',
						'',
						'<Callout>',
						'```',
						'[mdx fence](missing-mdx-fence.md)',
						'```',
						'</Callout>',
						'',
						'<Callout>',
						'',
						'    [mdx indented](missing-mdx-indented.md)',
						'',
						'</Callout>',
						'',
						'<Callout>',
						'',
						'- item',
						'    [mdx list link](missing-mdx-list-link.md)',
						'',
						'</Callout>',
						'',
						'<Callout>[mdx inline link](missing-mdx-inline-link.md)</Callout>',
						'',
						'<Callout>`[mdx inline code](missing-mdx-inline-code.md)`</Callout>',
						'',
						'<Callout><code>[mdx inline code tag](missing-mdx-code-tag.md)</code></Callout>',
						'',
						'<Callout>',
						'<pre><code>[mdx block pre](missing-mdx-block-pre.md)</code></pre>',
						'</Callout>'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const mdxDead = mdx.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		expect(mdxDead.some((message) => message.includes('missing-mdx-fence.md'))).toBe(false);
		expect(mdxDead.some((message) => message.includes('missing-mdx-indented.md'))).toBe(false);
		expect(mdxDead.some((message) => message.includes('missing-mdx-inline-code.md'))).toBe(false);
		expect(mdxDead.some((message) => message.includes('missing-mdx-block-pre.md'))).toBe(false);
		expect(mdxDead.some((message) => message.includes('missing-mdx-list-link.md'))).toBe(true);
		expect(mdxDead.some((message) => message.includes('missing-mdx-inline-link.md'))).toBe(true);
		expect(mdxDead.some((message) => message.includes('missing-mdx-code-tag.md'))).toBe(true);

		const htmlEdges = validateDocsSet(
			[
				{
					path: 'docs/html.md',
					content: [
						'# HTML',
						'',
						'<!-- [comment](missing-comment.md) -->',
						'<!--',
						'[multi comment](missing-multi-comment.md)',
						'-->',
						'<a data-href="missing-data-href.md">data</a>',
						'<a xlink:href="missing-xlink.md">xlink</a>',
						'<a title=" href=missing-title " href="missing-real-href.md">real</a>',
						'<h2 title=" id=fake" id="real">Real</h2>',
						'<h3 data-id="data-fake" id="a&amp;b">Entity</h3>',
						'',
						'[Real](#real) [Fake](#fake) [Data fake](#data-fake) [Entity](#a%26b)'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const htmlDead = htmlEdges.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		expect(htmlDead.some((message) => message.includes('missing-comment.md'))).toBe(false);
		expect(htmlDead.some((message) => message.includes('missing-multi-comment.md'))).toBe(false);
		expect(htmlDead.some((message) => message.includes('missing-data-href.md'))).toBe(false);
		expect(htmlDead.some((message) => message.includes('missing-xlink.md'))).toBe(false);
		expect(htmlDead.some((message) => message.includes('missing-real-href.md'))).toBe(true);
		expect(htmlDead.some((message) => message.includes('"#fake"'))).toBe(true);
		expect(htmlDead.some((message) => message.includes('"#real"'))).toBe(false);
		expect(htmlDead.some((message) => message.includes('"#data-fake"'))).toBe(true);
		expect(htmlDead.some((message) => message.includes('"#a&b"'))).toBe(false);

		const linkEdges = validateDocsSet(
			[
				{
					path: 'docs/link-edges.md',
					content: [
						'# Link Edges',
						'',
						'[escaped close\\](missing-escaped-close.md)',
						'[angle](<missing space.md>)',
						'Text <code>[inline code tag](missing-inline-code-tag.md)</code> after.',
						'Text <pre>[inline pre](missing-inline-pre.md)</pre> after.',
						'<pre><code>[block pre](missing-block-pre.md)</code></pre>'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const edgeDead = linkEdges.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		expect(edgeDead.some((message) => message.includes('missing-escaped-close.md'))).toBe(false);
		expect(edgeDead.some((message) => /missing(?:\s|%20)space\.md/.test(message))).toBe(true);
		expect(edgeDead.some((message) => message.includes('missing-inline-code-tag.md'))).toBe(true);
		expect(edgeDead.some((message) => message.includes('missing-inline-pre.md'))).toBe(true);
		expect(edgeDead.some((message) => message.includes('missing-block-pre.md'))).toBe(false);

		const deepContent = `${'> '.repeat(4000)}[deep](missing-deep.md)\n`;
		let deepResult: ReturnType<typeof validateDocsSet> | undefined;
		expect(() => {
			deepResult = validateDocsSet(
				[{ path: 'docs/deep.md', content: deepContent }],
				{ docsRoot: 'docs' }
			);
		}).not.toThrow();
		expect(deepResult!.ok).toBe(false);
		expect(
			deepResult!.issues.some(
				(item) =>
					item.code === 'invalid_markdown' &&
					item.path === 'docs/deep.md' &&
					item.message.includes('Unable to parse Markdown structure')
			)
		).toBe(true);
	});

	it('uses renderer HTML output for raw HTML/script/style/textarea/MDX Card and list/blockquote code probes', () => {
		const rawHtml = validateDocsSet(
			[
				{
					path: 'docs/raw.md',
					content: [
						'# Raw HTML',
						'',
						'<script>const a = \'<a href="missing-script.md">x</a>\';</script>',
						'',
						'<script><h2 id="script-heading">Fake</h2></script>',
						'',
						'<style>.x { background: url("missing-style.md"); }</style>',
						'',
						'<style><h2 id="style-heading">Fake</h2></style>',
						'',
						'<textarea><a href="missing-textarea.md">x</a></textarea>',
						'',
						'<textarea><h2 id="textarea-heading">Fake</h2></textarea>',
						'',
						'<!-- <a href="missing-comment.md">x</a> -->',
						'',
						'<!-- <h2 id="comment-heading">Fake</h2> -->',
						'',
						'<!DOCTYPE html>',
						'',
						'<?xml version="1.0"?>',
						'',
						'<![CDATA[<a href="missing-cdata.md">x</a>]]>',
						'',
						'<div>[div markdown](missing-div-md.md)</div>',
						'',
						'<div><a href="missing-div-html.md">x</a></div>',
						'',
						'<Foo href="missing-foo-attr.md">[foo markdown](missing-foo-md.md)</Foo>',
						'',
						'<Foo><h2 id="foo-heading">Foo Heading</h2></Foo>',
						'',
						'<Foo><a href="missing-foo-html.md">x</a></Foo>',
						'',
						'<a data-href="missing-data-href.md" xlink:href="missing-xlink.md" title="href=missing-title">x</a>',
						'',
						'<A HREF="missing-upper.md">upper</A>',
						'',
						'[Script anchor](#script-heading) [Style anchor](#style-heading) [Textarea anchor](#textarea-heading)'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const rawDead = rawHtml.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		for (const notLink of [
			'missing-script.md',
			'missing-style.md',
			'missing-textarea.md',
			'missing-comment.md',
			'missing-cdata.md',
			'missing-div-md.md',
			'missing-foo-attr.md',
			'missing-data-href.md',
			'missing-xlink.md',
			'missing-title',
			'missing-upper.md'
		]) {
			expect(rawDead.some((message) => message.includes(notLink)), notLink).toBe(false);
		}
		for (const realLink of [
			'missing-div-html.md',
			'missing-foo-md.md',
			'missing-foo-html.md',
			'#script-heading',
			'#style-heading',
			'#textarea-heading'
		]) {
			expect(rawDead.some((message) => message.includes(realLink)), realLink).toBe(true);
		}

		const mdxCards = validateDocsSet(
			[
				{
					path: 'docs/cards.md',
					content: [
						'# Cards',
						'',
						'<CardGroup>',
						'<Card title="Missing" href="missing-card.md">Body</Card>',
						'<Card title="External" href="https://example.com/card">Body</Card>',
						'<Card title="Anchor" href="#cards">Body</Card>',
						'<Card title="Unsafe" href="javascript:alert(1)">Body</Card>',
						'</CardGroup>',
						'',
						'<Callout>',
						'',
						'See [callout missing](missing-callout-link.md) and `code [ignored](ignored-callout.md)`.',
						'',
						'</Callout>'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const cardDead = mdxCards.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		expect(cardDead.some((message) => message.includes('missing-card.md'))).toBe(true);
		expect(cardDead.some((message) => message.includes('missing-callout-link.md'))).toBe(true);
		expect(cardDead.some((message) => message.includes('ignored-callout.md'))).toBe(false);
		expect(cardDead.some((message) => message.includes('example.com/card'))).toBe(false);
		expect(cardDead.some((message) => message.includes('javascript:'))).toBe(false);
		expect(
			mdxCards.issues.some(
				(item) => item.code === 'invalid_link' && item.message.includes('javascript:')
			)
		).toBe(false);

		const listNoBlank = validateDocsSet(
			[
				{
					path: 'docs/list-no-blank.md',
					content: [
						'# List No Blank',
						'',
						'- item',
						'  ```',
						'  [list fence no blank](missing-list-fence-no-blank.md)',
						'  ```',
						'## Immediately After',
						'- item',
						'  ~~~',
						'  [tilde no blank](missing-tilde-no-blank.md)',
						'  ~~~',
						'Paragraph immediately',
						'- item',
						'  > ```',
						'  > [list blockquote code](missing-list-bq-code.md)',
						'  > ```',
						'  > [list blockquote real link](missing-list-bq-real.md)',
						'> `inline bq code [ignored](missing-bq-inline.md)`',
						'>\t[tab bq indented](missing-bq-tab.md)',
						''
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const listNoBlankDead = listNoBlank.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		for (const masked of [
			'missing-list-fence-no-blank.md',
			'missing-tilde-no-blank.md',
			'missing-list-bq-code.md',
			'missing-bq-inline.md'
		]) {
			expect(listNoBlankDead.some((message) => message.includes(masked)), masked).toBe(false);
		}
		expect(
			listNoBlankDead.some((message) => message.includes('missing-bq-tab.md'))
		).toBe(true);
		expect(
			listNoBlankDead.some((message) => message.includes('missing-list-bq-real.md'))
		).toBe(true);

		const rendererSyntax = validateDocsSet(
			[
				{
					path: 'docs/renderer-syntax.md',
					content: [
						'# Renderer Syntax',
						'',
						'[nested [bracket] label](missing-nested-bracket.md)',
						'[balanced parens](missing(paren).md)',
						'',
						'- [list reference][list-ref]',
						'',
						'  [list-ref]: missing-list-ref.md',
						'',
						'<a title=\'href="missing-attribute-text.md"\'>attribute text</a>'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const rendererSyntaxDead = rendererSyntax.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		expect(rendererSyntaxDead.some((message) => message.includes('missing-nested-bracket.md'))).toBe(true);
		expect(rendererSyntaxDead.some((message) => /missing(?:\(|%28)paren(?:\)|%29)\.md/.test(message))).toBe(true);
		expect(rendererSyntaxDead.some((message) => message.includes('missing-list-ref.md'))).toBe(true);
		expect(rendererSyntaxDead.some((message) => message.includes('missing-attribute-text.md'))).toBe(false);
	});

	it('guards deep/adversarial documents quickly and still validates >2000 sibling MDX tags', () => {
		const nestedLists = Array.from(
			{ length: 800 },
			(_, index) => `${'  '.repeat(index)}- item ${index}`
		).join('\n');
		const repeatedListLine = `- `.repeat(800) + 'item\n';
		const deepBlockquote = `${'> '.repeat(4000)}[deep](missing.md)\n`;
		const hugeDeep = `${'> '.repeat(4000)}${'x'.repeat(1_500_000)}\n`;
		const hugeDocument = 'x'.repeat(2_100_000);
		const cases = [
			{ name: '800 nested lists', content: `# Deep\n\n${nestedLists}\n`, expected: /nesting|indentation/i },
			{ name: '4000 blockquotes', content: `# Deep\n\n${deepBlockquote}`, expected: /blockquote nesting/i },
			{ name: '1.5MB line with deep blockquote', content: `# Deep\n\n${hugeDeep}`, expected: /blockquote nesting/i },
			{ name: '>2MB document', content: `# Huge\n\n${hugeDocument}`, expected: /too large/i }
		];
		for (const scenario of cases) {
			const started = performance.now();
			const result = validateDocsSet(
				[{ path: 'docs/deep.md', content: scenario.content }],
				{ docsRoot: 'docs' }
			);
			const elapsed = performance.now() - started;
			expect(result.ok, scenario.name).toBe(false);
			expect(
				result.issues.some(
					(item) =>
						item.code === 'invalid_markdown' &&
						scenario.expected.test(item.message) &&
						item.message.includes('Unable to parse Markdown structure')
				),
				scenario.name
			).toBe(true);
			expect(elapsed, `${scenario.name} took ${elapsed.toFixed(1)}ms`).toBeLessThan(2000);
		}

		const repeatedListStarted = performance.now();
		const repeatedListResult = validateDocsSet(
			[{ path: 'docs/repeated-list.md', content: `# Deep\n\n${repeatedListLine}` }],
			{ docsRoot: 'docs' }
		);
		const repeatedListElapsed = performance.now() - repeatedListStarted;
		expect(repeatedListResult.ok).toBe(true);
		expect(repeatedListElapsed).toBeLessThan(1000);

		const manyTagsDoc = [
			'# Many Tags',
			'',
			...Array.from({ length: 2100 }, (_, index) => `<Callout>Tag ${index}</Callout>`),
			'',
			'[valid](#many-tags)'
		].join('\n');
		const tagsStarted = performance.now();
		const manyTagsResult = validateDocsSet(
			[{ path: 'docs/many-tags.md', content: manyTagsDoc }],
			{ docsRoot: 'docs' }
		);
		const tagsElapsed = performance.now() - tagsStarted;
		expect(manyTagsResult.ok).toBe(true);
		expect(tagsElapsed, `2100 MDX tags took ${tagsElapsed.toFixed(1)}ms`).toBeLessThan(3000);

		const nestedMdx = `# Deep MDX\n\n${'<Callout>'.repeat(100)}x${'</Callout>'.repeat(100)}\n`;
		const nestedMdxStarted = performance.now();
		const nestedMdxResult = validateDocsSet(
			[{ path: 'docs/nested-mdx.md', content: nestedMdx }],
			{ docsRoot: 'docs' }
		);
		const nestedMdxElapsed = performance.now() - nestedMdxStarted;
		expect(nestedMdxResult.ok).toBe(false);
		expect(
			nestedMdxResult.issues.some(
				(item) => item.code === 'invalid_markdown' && /component nesting/i.test(item.message)
			)
		).toBe(true);
		expect(nestedMdxElapsed).toBeLessThan(2000);
	});

	it('guards quadratic scanners, multiline/fence bypasses, and accepts valid code/comment/inline-code docs', () => {
		const repeatedA = `# Repeated\n\n${'<A'.repeat(100_000)}`;
		const repeatedStart = performance.now();
		const repeatedResult = validateDocsSet(
			[{ path: 'docs/quadratic.md', content: repeatedA }],
			{ docsRoot: 'docs' }
		);
		const repeatedElapsed = performance.now() - repeatedStart;
		expect(repeatedResult.ok).toBe(false);
		expect(
			repeatedResult.issues.some(
				(item) => item.code === 'invalid_markdown' && /raw "<" count/i.test(item.message)
			)
		).toBe(true);
		expect(repeatedElapsed).toBeLessThan(500);

		const renderStart = performance.now();
		const renderedRepeated = renderMarkdownDocument('<A'.repeat(100_000));
		const renderElapsed = performance.now() - renderStart;
		expect(renderedRepeated.html.length).toBeGreaterThan(0);
		expect(renderElapsed).toBeLessThan(1000);

		const bypassCases: Array<{ name: string; content: string; expected: RegExp }> = [
			{
				name: 'multiline opening tags',
				content: `# T\n\n${'<Callout\n>'.repeat(600)}`,
				expected: /component nesting/i
			},
			{
				name: 'mismatched closing tags',
				content: `# T\n\n${'<Callout></X>'.repeat(600)}`,
				expected: /component nesting/i
			},
			{
				name: 'multiline self-closing tags',
				content: `# T\n\n${'<Callout\n/>'.repeat(25_000)}`,
				expected: /component usage|raw "<" count/i
			},
			{
				name: '4-space fake fence then 20k tags',
				content: `# T\n\n    \`\`\`\n\n${'<Callout/>\n'.repeat(20_001)}`,
				expected: /component usage|raw "<" count/i
			},
			{
				name: '4-space fake fence then 3000 blockquotes',
				content: `# T\n\n    \`\`\`\n\n${'> '.repeat(3000)}\n`,
				expected: /blockquote nesting/i
			},
			{
				name: '70 nested lists',
				content: `# T\n\n${Array.from(
					{ length: 70 },
					(_, index) => `${'  '.repeat(index)}- item ${index}`
				).join('\n')}\n`,
				expected: /indentation|list nesting/i
			},
			{
				name: '120 nested lists',
				content: `# T\n\n${Array.from(
					{ length: 120 },
					(_, index) => `${'  '.repeat(index)}- item ${index}`
				).join('\n')}\n`,
				expected: /indentation|list nesting/i
			}
		];
		for (const scenario of bypassCases) {
			const started = performance.now();
			const result = validateDocsSet(
				[{ path: 'docs/bypass.md', content: scenario.content }],
				{ docsRoot: 'docs' }
			);
			const elapsed = performance.now() - started;
			expect(result.ok, scenario.name).toBe(false);
			expect(
				result.issues.some(
					(item) =>
						item.code === 'invalid_markdown' &&
						scenario.expected.test(item.message) &&
						item.message.includes('Unable to parse Markdown structure')
				),
				scenario.name
			).toBe(true);
			expect(elapsed, `${scenario.name} took ${elapsed.toFixed(1)}ms`).toBeLessThan(1000);
		}

		const unclosedStarted = performance.now();
		const unclosedResult = validateDocsSet(
			[
				{
					path: 'docs/unclosed-multiline.md',
					content: `# T\n\n${'<Callout\n'.repeat(5000)}`
				}
			],
			{ docsRoot: 'docs' }
		);
		const unclosedElapsed = performance.now() - unclosedStarted;
		expect(unclosedResult.ok).toBe(true);
		expect(unclosedResult.issues).toEqual([]);
		expect(unclosedElapsed).toBeLessThan(1000);

		const validCases: Array<{ name: string; content: string }> = [
			{
				name: 'inline code tags',
				content: `# Inline Code\n\n${'` <Callout> `\n'.repeat(65)}`
			},
			{
				name: 'blockquote fenced code',
				content: `# Blockquote Fence\n\n> \`\`\`jsx\n> ${'<Callout>'.repeat(65)}\n> \`\`\`\n`
			},
			{
				name: 'list fenced code',
				content: `# List Fence\n\n- item\n  \`\`\`jsx\n  ${'<Callout>'.repeat(65)}\n  \`\`\`\n`
			},
			{
				name: 'indented code',
				content: `# Indented Code\n\n    ${'<Callout>'.repeat(65)}\n`
			},
			{
				name: 'multiline HTML comment',
				content: `# Comment\n\n<!--\n${'<Callout>'.repeat(65)}\n-->\n`
			},
			{
				name: 'single-line HTML comment',
				content: `# Comment One Line\n\n<!-- ${'<Callout>'.repeat(65)} -->\n`
			},
			{
				name: 'normal sibling MDX tags',
				content: `# Many Tags\n\n${Array.from(
					{ length: 2100 },
					(_, index) => `<Callout>Tag ${index}</Callout>`
				).join('\n')}\n`
			},
			{
				name: 'escaped MDX tags are literal',
				content: `# Escaped Tags\n\n${'\\<Callout>'.repeat(600)}\n`
			}
		];
		for (const scenario of validCases) {
			const started = performance.now();
			const result = validateDocsSet(
				[{ path: 'docs/valid.md', content: scenario.content }],
				{ docsRoot: 'docs' }
			);
			const elapsed = performance.now() - started;
			expect(result.issues, scenario.name).toEqual([]);
			expect(result.ok, scenario.name).toBe(true);
			expect(elapsed, `${scenario.name} took ${elapsed.toFixed(1)}ms`).toBeLessThan(3000);
		}
	});

	it('maps link issue lines back to Markdown source lines including frontmatter and multiline tags', () => {
		const frontmatterLink = [
			'---',
			'title: Source Lines',
			'description: Line mapping',
			'---',
			'# Source Lines',
			'',
			'intro',
			'',
			'text',
			'',
			'prefix',
			'[frontmatter dead](missing-frontmatter-line.md)',
			''
		].join('\n');
		const frontmatterResult = validateDocsSet(
			[{ path: 'docs/frontmatter-lines.md', content: frontmatterLink }],
			{ docsRoot: 'docs' }
		);
		const frontmatterIssue = frontmatterResult.issues.find(
			(item) => item.code === 'dead_link' && item.message.includes('missing-frontmatter-line.md')
		);
		expect(frontmatterIssue?.line).toBe(12);

		const sourceLine10 = [
			'# Source Line Ten',
			'',
			'one',
			'two',
			'three',
			'four',
			'five',
			'six',
			'seven',
			'[line ten](missing-line-ten.md)',
			''
		].join('\n');
		const sourceLine10Result = validateDocsSet(
			[{ path: 'docs/line-ten.md', content: sourceLine10 }],
			{ docsRoot: 'docs' }
		);
		expect(
			sourceLine10Result.issues.find((item) => item.message.includes('missing-line-ten.md'))?.line
		).toBe(10);

		const multilineHtml = [
			'# Multiline HTML',
			'',
			'',
			'',
			'<a',
			'  class="missing"',
			'  href="missing-multiline-tag.md">Multiline</a>',
			''
		].join('\n');
		const multilineHtmlResult = validateDocsSet(
			[{ path: 'docs/multiline-html.md', content: multilineHtml }],
			{ docsRoot: 'docs' }
		);
		expect(
			multilineHtmlResult.issues.find((item) =>
				item.message.includes('missing-multiline-tag.md')
			)?.line
		).toBe(5);

		const mixedLines = [
			'# Mixed Lines',
			'',
			'<Card',
			'  title="Card"',
			'  href="missing-card-line.md">Card</Card>',
			'',
			'| Col | Link |',
			'| --- | --- |',
			'| Row | [table dead](missing-table-line.md) |',
			'',
			'Wiki [[missing-wiki-line|Wiki Label]]',
			'',
			'[reference dead][ref-line]',
			'',
			'[ref-line]: missing-reference-line.md',
			'',
			'```md',
			'[code dead](missing-code-line.md)',
			'```',
			''
		].join('\n');
		const mixedResult = validateDocsSet(
			[{ path: 'docs/mixed-lines.md', content: mixedLines }],
			{ docsRoot: 'docs' }
		);
		const lineFor = (needle: string): number | undefined =>
			mixedResult.issues.find((item) => item.message.includes(needle))?.line;
		expect(lineFor('missing-card-line.md')).toBe(3);
		expect(lineFor('missing-table-line.md')).toBe(9);
		expect(lineFor('missing-wiki-line')).toBe(11);
		expect(lineFor('missing-reference-line.md')).toBe(15);
		expect(lineFor('missing-code-line.md')).toBeUndefined();
	});

	it('resolves relative internal links from the current page directory', () => {
		const result = validateDocsSet(
			[
				{
					path: 'docs/guides/intro.md',
					content: [
						'# Intro',
						'',
						'[same api](api/ref.md)',
						'[dot api](./api/ref.md)',
						'[parent api](../api/ref.md)',
						'[root api](/api/root.md)',
						'[same anchor](#intro)',
						'[wrong root-like](api/other.md)',
						'[wrong nested](guides/other.md)'
					].join('\n')
				},
				{ path: 'docs/guides/api/ref.md', content: '# Guides API' },
				{ path: 'docs/api/ref.md', content: '# Root API' },
				{ path: 'docs/api/root.md', content: '# Rooted API' },
				{ path: 'docs/api/other.md', content: '# Other Root API' },
				{ path: 'docs/guides/other.md', content: '# Guides Other' }
			],
			{ docsRoot: 'docs' }
		);
		const deadMessages = result.issues
			.filter((item) => item.code === 'dead_link')
			.map((item) => item.message);
		for (const valid of [
			'api/ref.md',
			'./api/ref.md',
			'../api/ref.md',
			'/api/root.md',
			'#intro'
		]) {
			expect(
				result.issues.some(
					(item) => item.code === 'dead_link' && item.message.includes(`"${valid}"`)
				),
				valid
			).toBe(false);
		}
		expect(deadMessages.some((message) => message.includes('"api/other.md"'))).toBe(true);
		expect(deadMessages.some((message) => message.includes('"guides/other.md"'))).toBe(true);
	});

	it('bounds analysis cache to extracted data and validates frontmatter/H1/OpenAPI edge cases', () => {
		resetDocsValidationCacheForTests();
		const mathBody = `# Math\n\n${'$x^2 + y^2 = z^2$ '.repeat(1600)}`;
		const mathResult = validateDocsSet(
			[{ path: 'docs/math-cache.md', content: mathBody }],
			{ docsRoot: 'docs' }
		);
		expect(mathResult.ok).toBe(true);
		const mathStats = getDocsValidationCacheStatsForTests();
		expect(mathStats.entries).toBe(1);
		expect(mathStats.chars).toBeLessThan(mathBody.length + 5000);

		for (let index = 0; index < 20; index += 1) {
			const body = `# Multi ${index}\n\n${`Paragraph ${index} `.repeat(1200)}`;
			const result = validateDocsSet(
				[{ path: `docs/multi-${index}.md`, content: body }],
				{ docsRoot: 'docs' }
			);
			expect(result.ok).toBe(true);
		}
		const multiStats = getDocsValidationCacheStatsForTests();
		expect(multiStats.entries).toBeGreaterThan(1);
		expect(multiStats.entries).toBeLessThanOrEqual(512);
		expect(multiStats.chars).toBeLessThan(2_000_000);

		const emptyFrontmatter = parseDocFile(
			'docs/empty-fm.md',
			'---\n---\n# Empty Frontmatter Title\n'
		);
		expect(emptyFrontmatter.issues).toEqual([]);
		expect(emptyFrontmatter.metadata?.title).toBe('Empty Frontmatter Title');

		const nonTopLevelH1s = [
			'> # Quoted Heading',
			'- # List Heading',
			'<details><summary>More</summary><h1>Details Heading</h1></details>',
			'<Callout>\n\n# Callout Heading\n\n</Callout>',
			'<h1>Raw HTML Heading</h1>',
			'<h1 id="raw-id">Raw HTML Id Heading</h1>'
		];
		for (const content of nonTopLevelH1s) {
			const parsed = parseDocFile('docs/non-top-h1.md', content);
			expect(parsed.metadata?.title, content).toBeUndefined();
			expect(
				parsed.issues.some(
					(item) =>
						item.code === 'invalid_frontmatter' &&
						item.message.includes('top-level H1')
				),
				content
			).toBe(true);
		}

		const outsideOpenApi = validateDocsSet(
			[
				{
					path: 'outside/api/legacy.json',
					content: JSON.stringify({ openapi: '2.0', info: {}, paths: {} })
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(outsideOpenApi.ok).toBe(true);
		expect(outsideOpenApi.openApiFiles).toEqual([]);

		const unusedReference = validateDocsSet(
			[
				{
					path: 'docs/unused-ref.md',
					content: '# Unused Ref\n\n[unused]: missing-unused.md\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(unusedReference.ok).toBe(true);
		expect(unusedReference.issues).toEqual([]);

		const strippedSchemes = validateDocsSet(
			[
				{
					path: 'docs/schemes.md',
					content: [
						'# Schemes',
						'',
						'[ftp](ftp://example.com/file)',
						'<a href="javascript:alert(1)">js</a>',
						'<a href="data:text/html,<h1>x</h1>">data</a>',
						'<a href="http:example.com">bad http</a>',
						'![unchecked image](missing-image.png)'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(strippedSchemes.ok).toBe(true);
		expect(strippedSchemes.issues).toEqual([]);
	});

	it('detects ambiguous dual manifest candidates in one docs set', () => {
		const result = validateDocsSet(
			[
				{
					path: 'docs/docs.json',
					content: JSON.stringify({
						name: 'Valid Manifest',
						navigation: { groups: [{ group: 'Guides', pages: ['guide'] }] }
					})
				},
				{
					path: 'docs.json',
					content: JSON.stringify({
						name: 'Ghost Manifest',
						navigation: { groups: [{ group: 'Ghosts', pages: ['ghost/page'] }] }
					})
				},
				{ path: 'docs/guide.md', content: '# Guide' }
			],
			{ docsRoot: 'docs' }
		);
		expect(result.ok).toBe(false);
		expect(result.manifestPath).toBeNull();
		expect(
			result.issues.filter(
				(item) => item.code === 'invalid_manifest' && item.message.includes('Ambiguous')
			).length
		).toBe(2);
	});

	it('anchors frontmatter opening at file start and supports empty/CRLF frontmatter blocks', () => {
		const horizontalRule = parseDocFile(
			'docs/hr.md',
			'# Guide\n\n---\ntitle: Sneaky\n---\n'
		);
		expect(horizontalRule.frontmatter).toEqual({});
		expect(horizontalRule.body).toBe('# Guide\n\n---\ntitle: Sneaky\n---\n');
		expect(horizontalRule.metadata?.title).toBe('Guide');
		expect(horizontalRule.issues).toEqual([]);

		const fenced = parseDocFile(
			'docs/fenced-frontmatter.md',
			'```\n---\ntitle: Sneaky\n---\n```\n# Real\n'
		);
		expect(fenced.frontmatter).toEqual({});
		expect(fenced.body).toContain('---\ntitle: Sneaky\n---');
		expect(fenced.metadata?.title).toBe('Real');
		expect(fenced.issues).toEqual([]);

		const empty = parseDocFile('docs/empty.md', '---\n---\n# Empty Title\n');
		expect(empty.frontmatter).toEqual({});
		expect(empty.body).toBe('# Empty Title\n');
		expect(empty.metadata?.title).toBe('Empty Title');
		expect(empty.issues).toEqual([]);

		const emptyThenRule = parseDocFile(
			'docs/empty-rule.md',
			'---\n---\n# Real Title\n---\ntitle: Sneaky\n---\n'
		);
		expect(emptyThenRule.frontmatter).toEqual({});
		expect(emptyThenRule.body).toBe('# Real Title\n---\ntitle: Sneaky\n---\n');
		expect(emptyThenRule.metadata?.title).toBe('Real Title');
		expect(emptyThenRule.issues).toEqual([]);

		const normal = parseDocFile(
			'docs/normal.md',
			'---\ntitle: Normal\ndescription: Desc\n---\n# Body\n'
		);
		expect(normal.frontmatter).toMatchObject({ title: 'Normal', description: 'Desc' });
		expect(normal.body).toBe('# Body\n');
		expect(normal.metadata?.title).toBe('Normal');

		const crlf = parseDocFile(
			'docs/crlf.md',
			'---\r\ntitle: CRLF\r\ndescription: Desc\r\n---\r\n# Body\r\n'
		);
		expect(crlf.frontmatter).toMatchObject({ title: 'CRLF', description: 'Desc' });
		expect(crlf.body).toBe('# Body\r\n');
		expect(crlf.metadata?.title).toBe('CRLF');

		const unclosed = parseDocFile('docs/unclosed.md', '---\ntitle: Open\n# Not closed\n');
		expect(
			unclosed.issues.some((item) =>
				item.message.includes('Unclosed YAML frontmatter delimiter')
			)
		).toBe(true);
	});

	it('ignores raw HTML H1 for title fallback and requires a top-level Markdown H1', () => {
		const rawBefore = parseDocFile(
			'docs/raw-before.md',
			'<h1 id="real">Raw Fake</h1>\n\n# Real\n'
		);
		expect(rawBefore.metadata?.title).toBe('Real');

		const rawAfter = parseDocFile(
			'docs/raw-after.md',
			'# Real\n\n<h1 id="real">Raw Fake</h1>\n'
		);
		expect(rawAfter.metadata?.title).toBe('Real');

		const rawOnly = parseDocFile(
			'docs/raw-only.md',
			'<h1 id="raw-id">Raw Fake</h1>\n'
		);
		expect(rawOnly.metadata).toBeNull();
		expect(
			rawOnly.issues.some(
				(item) =>
					item.code === 'invalid_frontmatter' && item.message.includes('top-level H1')
			)
		).toBe(true);

		const nestedCollision = parseDocFile(
			'docs/nested-collision.md',
			'<Callout>\n\n# Hidden Title\n\n</Callout>\n\n<h1 id="hidden-title">Hidden Title</h1>\n'
		);
		expect(nestedCollision.metadata).toBeNull();
		expect(
			nestedCollision.issues.some(
				(item) =>
					item.code === 'invalid_frontmatter' && item.message.includes('top-level H1')
			)
		).toBe(true);

		const quotedCollision = parseDocFile(
			'docs/quoted-collision.md',
			'> # Hidden Title\n\n<h1 id="hidden-title">Hidden Title</h1>\n'
		);
		expect(quotedCollision.metadata).toBeNull();

		const markup = parseDocFile(
			'docs/markup-h1.md',
			'# Real **Bold** &amp; `Code`\n'
		);
		expect(markup.metadata?.title).toBe('Real Bold & Code');
	});

	it('enforces stateless pre-check limits and keeps quote-aware linear MDX rendering safe', () => {
		const validate = (content: string) =>
			validateDocsSet([{ path: 'docs/limits.md', content }], { docsRoot: 'docs' });

		const backtickRun = '`'.repeat(10_001);
		expect(
			validate(`# T\n\n${backtickRun}`).issues.some(
				(item) => item.code === 'invalid_markdown' && /raw backtick count/i.test(item.message)
			)
		).toBe(true);
		expect(
			validate(`# T\n\n${'<'.repeat(10_001)}`).issues.some(
				(item) => item.code === 'invalid_markdown' && /raw "<" count/i.test(item.message)
			)
		).toBe(true);
		expect(
			validate(`# T\n\n${'['.repeat(20_001)}`).issues.some(
				(item) => item.code === 'invalid_markdown' && /raw "\[" count/i.test(item.message)
			)
		).toBe(true);
		expect(
			validate(`# T\n\n${' '.repeat(129)}x`).issues.some(
				(item) =>
					item.code === 'invalid_markdown' && /indentation exceeds 128/i.test(item.message)
			)
		).toBe(true);
		expect(
			validate(`# T\n\n${'\t'.repeat(33)}x`).issues.some(
				(item) =>
					item.code === 'invalid_markdown' && /indentation exceeds 128/i.test(item.message)
			)
		).toBe(true);
		expect(
			validate(`# T\n\n${'> '.repeat(65)}x`).issues.some(
				(item) =>
					item.code === 'invalid_markdown' && /blockquote nesting exceeds 64/i.test(item.message)
			)
		).toBe(true);
		expect(
			validate(
				`# T\n\n${'<Callout>'.repeat(65)}x${'</Callout>'.repeat(65)}`
			).issues.some(
				(item) =>
					item.code === 'invalid_markdown' && /component nesting exceeds 64/i.test(item.message)
			)
		).toBe(true);

		expect(validate(`# T\n\n${' '.repeat(128)}indented code\n`).ok).toBe(true);
		expect(validate(`# T\n\n${'> '.repeat(64)}x\n`).ok).toBe(true);
		const inlineCodeLine = '`<Callout>`'.repeat(65);
		expect(validate(`# T\n\n${inlineCodeLine}\n`).ok).toBe(true);
		const multilineInlineSpan = '`<Callout>\n<Callout>`\n'.repeat(65);
		expect(validate(`# T\n\n${multilineInlineSpan}`).ok).toBe(true);
		const longInline = '`' + '<Callout>'.repeat(600) + '`';
		expect(validate(`# T\n\n${longInline}\n`).ok).toBe(true);

		const quotedCards = `# T\n\n${'<Card title="see <Callout>">ok</Card>\n'.repeat(65)}`;
		const quotedResult = validate(quotedCards);
		expect(quotedResult.ok).toBe(true);
		expect(quotedResult.issues).toEqual([]);
		const quotedHtml = renderMarkdownDocument(quotedCards).html;
		expect(quotedHtml).toContain('mdx-card');
		expect(quotedHtml).toContain('see &lt;Callout&gt;');

		const longAttrResult = validate(
			`# T\n\n<Card title="${'a'.repeat(6000)}">x</Card>\n`
		);
		expect(longAttrResult.ok).toBe(true);
		const longSelfClosing = validate(
			`# T\n\n<Callout title="${'b'.repeat(5000)}" />\n`
		);
		expect(longSelfClosing.ok).toBe(true);
		expect(
			validate(`# T\n\n<!-- ${'<Callout/>'.repeat(8000)} -->\n`).ok
		).toBe(true);
	});

	it('maps source lines linearly for repeated, shadowed, escaped, entity and unmatched links', () => {
		const manyStarted = performance.now();
		const manyLinks = Array.from({ length: 800 }, (_, index) => `[link ${index}](missing-same.md)`).join(
			'\n'
		);
		const many = validateDocsSet(
			[
				{
					path: 'docs/many-links.md',
					content: `# Many Links\n\n${manyLinks}\n`
				}
			],
			{ docsRoot: 'docs' }
		);
		const manyElapsed = performance.now() - manyStarted;
		expect(many.ok).toBe(false);
		expect(
			many.issues.filter(
				(item) => item.code === 'dead_link' && item.message.includes('missing-same.md')
			)
		).toHaveLength(800);
		expect(many.issues[0]?.line).toBe(3);
		expect(many.issues[799]?.line).toBe(802);
		expect(manyElapsed).toBeLessThan(500);

		const shadows = validateDocsSet(
			[
				{
					path: 'docs/shadows.md',
					content: [
						'# Shadows',
						'',
						'![image shadow](missing-shadow.md)',
						'',
						'```md',
						'[fence shadow](missing-fence-shadow.md)',
						'```',
						'',
						'<!-- [comment shadow](missing-comment-shadow.md) -->',
						'',
						'`[inline shadow](missing-inline-shadow.md)`',
						'',
						'<span data-href="missing-data-shadow.md" xlink:href="missing-xlink-shadow.md">span</span>',
						'',
						'<a href="missing-shadow.md">real shadow</a>',
						'',
						'[fence real](missing-fence-shadow.md)'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const shadowLine = (needle: string) =>
			shadows.issues.find(
				(item) => item.code === 'dead_link' && item.message.includes(needle)
			)?.line;
		expect(shadowLine('"missing-shadow.md"')).toBe(15);
		expect(shadowLine('"missing-fence-shadow.md"')).toBe(17);
		for (const ignored of [
			'missing-data-shadow.md',
			'missing-xlink-shadow.md',
			'missing-comment-shadow.md',
			'missing-inline-shadow.md'
		]) {
			expect(shadows.issues.some((item) => item.message.includes(ignored)), ignored).toBe(false);
		}

		const entityLinks = validateDocsSet(
			[
				{
					path: 'docs/entities.md',
					content: [
						'# Entities',
						'',
						'[dec](a&#38;b.md)',
						'[hex](a&#x26;b.md)',
						'[named](a&amp;b.md)',
						'<a href="a&#38;b.md">html dec</a>',
						'<a href="a&amp;b.md">html named</a>',
						'[escaped](escaped\\-dest.md)',
						'[angle](<angle dest.md>)',
						'[percent](percent%20dest.md)'
					].join('\n')
				}
			],
			{ docsRoot: 'docs' }
		);
		const entityLines = entityLinks.issues
			.filter((item) => item.code === 'dead_link' && item.message.includes('"a&b.md"'))
			.map((item) => item.line);
		expect(entityLines).toEqual([3, 4, 5, 6, 7]);
		const lineFor = (needle: string) =>
			entityLinks.issues.find(
				(item) => item.code === 'dead_link' && item.message.includes(needle)
			)?.line;
		expect(lineFor('"escaped-dest.md"')).toBe(8);
		expect(lineFor('"angle%20dest.md"')).toBe(9);
		expect(lineFor('"percent%20dest.md"')).toBe(10);

		const crlfFrontmatter = validateDocsSet(
			[
				{
					path: 'docs/crlf-lines.md',
					content: '---\r\ntitle: CRLF\r\n---\r\n# CRLF\r\n\r\n[dead](missing-crlf.md)\r\n'
				}
			],
			{ docsRoot: 'docs' }
		);
		expect(
			crlfFrontmatter.issues.find((item) => item.message.includes('missing-crlf.md'))?.line
		).toBe(6);

		const unmatched = validateDocsSet(
			[{ path: 'docs/unmatched.md', content: '# Unmatched\n\n<https://>\n' }],
			{ docsRoot: 'docs' }
		);
		const unmatchedIssue = unmatched.issues.find((item) => item.code === 'invalid_link');
		expect(unmatchedIssue).toBeDefined();
		expect(unmatchedIssue?.message).toContain('Invalid external URL');
		expect(unmatchedIssue?.line).toBeUndefined();
	});

	it('runs as a standalone CLI with zero/non-zero exit codes and JSON output', async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-check-docs-'));
		try {
			await writeFile(
				path.join(dir, 'guide.md'),
				'---\ntitle: CLI Guide\n---\n# CLI Guide\n\n[API](api/reference.md)\n'
			);
			await writeFile(path.join(dir, 'openapi.yaml'), VALID_OPENAPI);
			const apiDir = path.join(dir, 'api');
			await mkdir(apiDir, { recursive: true });
			await writeFile(
				path.join(apiDir, 'reference.md'),
				'---\ntitle: API Reference\n---\n# API Reference'
			);
			const validRun = spawnSync(
				process.execPath,
				[
					'--experimental-strip-types',
					path.resolve('scripts/check-docs.ts'),
					'--dir',
					dir,
					'--format',
					'json'
				],
				{ encoding: 'utf8', timeout: 30_000 }
			);
			expect(validRun.status).toBe(0);
			const validJson = JSON.parse(validRun.stdout) as { ok: boolean; errorCount: number };
			expect(validJson.ok).toBe(true);
			expect(validJson.errorCount).toBe(0);

			await writeFile(path.join(dir, 'broken.md'), '# Broken\n\n[missing](nope.md)\n');
			const invalidRun = spawnSync(
				process.execPath,
				[
					'--experimental-strip-types',
					path.resolve('scripts/check-docs.ts'),
					'--dir',
					dir,
					'--format',
					'json'
				],
				{ encoding: 'utf8', timeout: 30_000 }
			);
			expect(invalidRun.status).toBe(1);
			const invalidJson = JSON.parse(invalidRun.stdout) as {
				ok: boolean;
				issues: Array<{ code: string }>;
			};
			expect(invalidJson.ok).toBe(false);
			expect(invalidJson.issues.some((item) => item.code === 'dead_link')).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
