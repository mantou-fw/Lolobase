import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	getManifestExcludeRules,
	getManifestRedirects,
	getManifestVersions,
	isManifestPathExcluded,
	normalizeStoredDocsManifest,
	parseDocsManifest,
	requireDocsManifest,
	resolveManifestBranding
} from '../../domain/docs/docs-manifest.js';
import { closeTestDatabase, hasTestDatabaseUrl, loadTestEnv, resetTestDatabase } from '../db/test-helpers.js';
import { insertPage } from '../repositories/page.repo.js';
import { insertAsset } from '../repositories/asset.repo.js';
import { insertFolder } from '../repositories/folder.repo.js';
import {
	findWorkspaceBySlug,
	insertWorkspace,
	updateWorkspaceDocsManifest
} from '../repositories/workspace.repo.js';
import { insertRole } from '../repositories/rbac.repo.js';
import { getPool } from '../db/client.js';
import { pagePathSchema } from '../../domain/page/page.schema.js';
import {
	authenticateMcpBearerToken,
	createMcpToken
} from '../services/mcp-token.service.js';
import { handleMcpRpcMessage } from '../mcp/protocol.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import {
	deleteWorkspaceDocsSnippet,
	getWorkspaceDocsSnippetMap,
	listWorkspaceDocsSnippets,
	saveWorkspaceDocsSnippet
} from './docs-snippet.service.js';
import {
	exportWorkspaceDocsManifest,
	getPublicWorkspaceDocsManifest,
	getWorkspaceDocsManifest,
	importWorkspaceDocsManifest
} from './docs-manifest.service.js';
import { renderMarkdownDocument, renderPublicMarkdownDocument } from './markdown.service.js';
import {
	assertSafeOpenApiTarget,
	buildOpenApiCodeExamples,
	isPrivateOrReservedAddress,
	isUrlAllowedByBase,
	parseAndRenderOpenApiDocument,
	parseOpenApiDocument,
	renderOpenApiDocumentHtml,
	validateOpenApiTryItOutTarget
} from './openapi.service.js';
import { sanitizeRenderedHtml, extractPublicAssetIdsFromRenderedHtml } from '../security/sanitizer.js';
import { getPageDetailByPath } from './page.service.js';
import {
	consumeOpenApiTryCoarseSlot,
	getConfiguredOpenApiAllowedBaseUrls,
	createPinnedLookup,
	resetOpenApiTryRateLimits,
	tryOpenApiRequest
} from './openapi-try.service.js';
import * as openapiTryService from './openapi-try.service.js';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	PUBLIC_DOCS_HTML_CACHE_CONTROL,
	buildLlmsFullTxt,
	buildLlmsTxt,
	buildSitemapXml,
	findPublicDocsRedirect,
	getPublicDocsHomePath,
	getPublicDocsShell,
	getPublicPageMarkdown,
	getPublicPages,
	getPublicSiteOrigin,
	loadPublicDocsPage,
	searchPublicDocs
} from './public-docs.service.js';
import { GET as getSitemapXml } from '../../../routes/sitemap.xml/+server.js';
import { GET as getRobots } from '../../../routes/robots.txt/+server.js';
import { GET as getLlmsTxt } from '../../../routes/llms.txt/+server.js';
import { GET as getLlmsFullTxt } from '../../../routes/llms-full.txt/+server.js';
import { GET as getSkillMd } from '../../../routes/skill.md/+server.js';
import { POST as postTryOpenApi } from '../../../routes/_api/openapi/try/+server.js';
import { GET as getRawMarkdown } from '../../../routes/w/[workspace]/[...path].md/+server.js';
import { load as loadDocsPage } from '../../../routes/w/[workspace]/[...path]/+page.server.js';
import { load as loadHomeDocsPage } from '../../../routes/w/[workspace]/+page.server.js';
import { GET as getPublicAsset } from '../../../routes/w/[workspace]/_assets/[id]/+server.js';
import {
	clearPublicAssetReferenceCaches,
	readPublicAssetBinary
} from './public-asset.service.js';
import { resetRouteRateLimitsForTests } from '../security/route-limits.js';
import * as markdownService from './markdown.service.js';

loadTestEnv();

const SAMPLE_YAML = `openapi: 3.0.3
info:
  title: Petstore API
  version: 1.2.3
  description: Sample API for docs rendering
servers:
  - url: https://api.example.com/v1
security:
  - bearerAuth: []
tags:
  - name: Pets
    description: Pet operations
paths:
  /pets/{petId}:
    get:
      tags: [Pets]
      summary: Get a pet
      parameters:
        - name: petId
          in: path
          required: true
          schema:
            type: string
        - name: verbose
          in: query
          schema:
            type: boolean
      responses:
        '200':
          description: Pet found
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Pet'
    post:
      tags: [Pets]
      summary: Update a pet
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/Pet'
      responses:
        '201':
          description: Updated
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
  schemas:
    Pet:
      type: object
      required: [id, name]
      properties:
        id:
          type: integer
        name:
          type: string
          description: Pet name
        parent:
          $ref: '#/components/schemas/Pet'
`;

function fakeTagEvent(pathname: string, params: Record<string, string> = {}) {
	const url = new URL(pathname, 'https://docs.example');
	return { url, params, setHeaders: () => undefined };
}

describe('Phase 5 domain: manifest validation + MDX component whitelist + OpenAPI + SSRF', () => {
	it('validates docs manifest strictly and resolves navigation/redirect/exclude/branding', () => {
		const parsed = requireDocsManifest({
			name: 'Docs Site',
			branding: {
				name: 'Acme Docs',
				logo: '/assets/logo.svg',
				colors: { primary: '#0ea5e9', accent: '#f59e0b' }
			},
			theme: { mode: 'dark', background: '#ffffff' },
			navigation: {
				tabs: [{ tab: 'Guides', groups: [{ group: 'Start', pages: ['Guides/Getting_Started'] }] }],
				groups: [{ title: 'Reference', pages: [{ path: 'api/reference', title: 'API' }] }]
			},
			versions: [{ id: 'v2', label: 'v2', default: true }, 'v1'],
			redirects: { 'old/guide': '/New/Guide' },
			exclude: ['internal/*', 'secret/page', { path: 'prefix', match: 'prefix' }],
			openapi: {
				sources: { petstore: { content: SAMPLE_YAML } },
				tryItOut: true,
				allowedBaseUrls: ['https://api.example.com/v1']
			}
		});
		expect(parsed.name).toBe('Docs Site');
		expect(parsed.navigation?.groups[0]?.title).toBe('Reference');
		expect(parsed.navigation?.tabs[0]?.tab).toBe('Guides');
		expect(parsed.redirects).toEqual([{ from: 'old/guide', to: 'new/guide' }]);
		expect(getManifestRedirects(parsed)[0]).toEqual({ from: 'old/guide', to: 'new/guide' });
		expect(getManifestVersions(parsed).map((version) => version.id)).toEqual(['v2', 'v1']);
		expect(isManifestPathExcluded(parsed, 'internal/anything')).toBe(true);
		expect(isManifestPathExcluded(parsed, 'secret/page')).toBe(true);
		expect(isManifestPathExcluded(parsed, 'prefix/path')).toBe(true);
		expect(isManifestPathExcluded(parsed, 'public/page')).toBe(false);
		expect(getManifestExcludeRules(parsed).length).toBe(3);
		const branding = resolveManifestBranding(parsed, 'Fallback');
		expect(branding.name).toBe('Acme Docs');
		expect(branding.logo).toBe('/assets/logo.svg');
		expect(branding.colors.primary).toBe('#0ea5e9');
		expect(branding.mode).toBe('dark');

		const invalidCases: unknown[] = [
			{ branding: { colors: { primary: 'not-a-color' } } },
			{ branding: { logo: 'javascript:alert(1)' } },
			{ branding: { logo: '//evil.example/logo.png' } },
			{ branding: { logo: 'data:image/svg+xml;base64,AAAA' } },
			{ redirects: [{ from: 'old', to: 'https://evil.example/phish' }] },
			{ redirects: [{ from: 'old', to: '//evil.example/phish' }] },
			{ redirects: [{ from: '_edit/home', to: 'home' }] },
			{ redirects: [{ from: 'old', to: 'javascript:alert(1)' }] },
			{ exclude: ['../escape'] },
			{ navigation: { groups: [{ title: 'Bad', pages: ['https://evil.example'] }] } },
			{ openapi: { allowedBaseUrls: ['ftp://example.com'] } },
			{ openapi: { allowedBaseUrls: ['https://user:pass@example.com'] } },
			{ openapi: { sources: { bad: { title: 'Missing content' } } } },
			{ unknownTopLevelField: true },
			{ branding: { unknownBrandingField: true } },
			{ redirects: [{ from: 'same/page', to: 'same/page' }] },
			{ redirects: [{ from: 'loop/a', to: 'loop/b' }, { from: 'loop/b', to: 'loop/a' }] },
			{ redirects: [{ from: 'dup/page', to: 'x' }, { from: 'dup/page', to: 'y' }] },
			{
				navigation: {
					groups: [
						{ group: 'Duplicate', pages: ['one'] },
						{ group: 'Duplicate', pages: ['two'] }
					]
				}
			},
			{
				navigation: {
					groups: [{ group: 'Same Group', pages: ['one', 'one'] }]
				}
			},
			{
				navigation: {
					tabs: [
						{ tab: 'Same Tab', groups: [] },
						{ tab: 'Same Tab', groups: [] }
					]
				}
			},
			{
				versions: [
					{ id: 'v1', label: 'one' },
					{ id: 'v1', label: 'duplicate' }
				]
			},
			{ versions: ['bad/version'] },
			{ versions: [{ default: true }] },
			{ versions: [{ id: 'V1', label: 'uppercase' }] },
			{ versions: [{ id: 'v1_beta', label: 'underscore' }] },
			{ versions: [{ slug: 'v1 beta' }] },
			{ versions: [{ label: '!!!' }] },
			{ versions: ['V1'] },
			{ versions: ['v1_beta'] },
			{ versions: [{ id: '-v1' }] },
			{ versions: [{ slug: 'v1--beta' }] }
		];
		for (const invalid of invalidCases) {
			expect(parseDocsManifest(invalid).success).toBe(false);
		}
		expect(parseDocsManifest({ versions: [{ id: 'v1-beta', label: 'Beta' }] }).success).toBe(true);
		expect(parseDocsManifest({ versions: [{ label: 'Version 1' }] }).success).toBe(true);
		expect(getManifestVersions({ versions: [{ label: 'Version 1' }] })[0]?.id).toBe('version-1');
		expect(normalizeStoredDocsManifest({ branding: { colors: { primary: 'bad' } } })).toBeNull();
		for (const badPath of ['../evil', './evil', '..', 'foo/../../_edit']) {
			expect(pagePathSchema.safeParse(badPath).success, badPath).toBe(false);
		}
		expect(pagePathSchema.safeParse('guides/good-path').success).toBe(true);
	});

	it('renders whitelisted MDX components + snippets and blocks XSS/injection vectors', () => {
		const md = [
			'<Callout type="warning" icon="!" title="Heads up">',
			'Callout **body** with [safe](https://example.com).',
			'</Callout>',
			'',
			'<Steps>',
			'<Step title="Step One">First step body</Step>',
			'<Step title="Step Two">Second step body</Step>',
			'</Steps>',
			'',
			'<Tabs labels="JavaScript,Python">',
			'<Tab label="JavaScript">JS pane</Tab>',
			'<Tab label="Python">PY pane</Tab>',
			'</Tabs>',
			'',
			'<CodeGroup title="Shell"><pre><code>echo ok</code></pre></CodeGroup>',
			'',
			'<CardGroup>',
			'<Card title="Card One" href="/docs/page" icon="*">Card body</Card>',
			'<Card title="External" href="https://example.com" />',
			'</CardGroup>',
			'',
			'<Accordion title="FAQ">',
			'Accordion answer',
			'</Accordion>',
			'',
			'```mermaid',
			'flowchart LR',
			'  A --> B',
			'```',
			'',
			'Inline snippet: {{snippet:install}}',
			'',
			'<Snippet name="install" />',
			'<Snippet name="missing-snippet" />'
		].join('\n');
		const rendered = renderMarkdownDocument(md, {
			snippets: { install: 'SNIPPET_CONTENT **strong**' }
		});
		expect(rendered.html).toContain('mdx-callout');
		expect(rendered.html).toContain('Heads up');
		expect(rendered.html).toContain('mdx-steps');
		expect(rendered.html).toContain('mdx-step');
		expect(rendered.html).toContain('Step One');
		expect(rendered.html).toContain('mdx-tabs');
		expect(rendered.html).toContain('JavaScript');
		expect(rendered.html).toContain('PY pane');
		expect(rendered.html).toContain('mdx-code-group');
		expect(rendered.html).toContain('mdx-card-group');
		expect(rendered.html).toContain('href="/docs/page"');
		expect(rendered.html).toContain('target="_blank"');
		expect(rendered.html).toContain('rel="noopener noreferrer"');
		expect(rendered.html).toContain('<details class="mdx-accordion"');
		expect(rendered.html).toContain('FAQ');
		expect(rendered.html).toContain('SNIPPET_CONTENT');
		expect(rendered.html).toContain('<strong>strong</strong>');
		expect(rendered.html).toContain('Missing snippet');
		expect(rendered.html).toContain('data-diagram-type="mermaid"');

		const xss = renderMarkdownDocument(
			[
				'<Callout type="info" title="<script>alert(1)</script>" onclick="alert(2)">',
				'<img src="x" onerror="alert(3)">',
				'<script>alert(4)</script>',
				'</Callout>',
				'<Card href="javascript:alert(5)" title="Bad Link">bad card</Card>',
				'<Card href="data:text/html,<script>alert(6)</script>" title="Data Link">data card</Card>',
				'<Tabs labels="<img src=x onerror=alert(7)>">tab body</Tabs>',
				'<UnknownComponent onload="alert(8)" title="x">fallback text</UnknownComponent>',
				'<Accordion title="<svg onload=alert(9)>">body</Accordion>',
				'<iframe src="javascript:alert(10)"></iframe>'
			].join('\n'),
			{ snippets: { evil: '<script>alert(11)</script>\n\n**safe bold**' } }
		);
		expect(xss.html).not.toContain('<script');
		expect(xss.html).not.toContain('<iframe');
		expect(xss.html).not.toMatch(/<[^>]+\sonclick=/i);
		expect(xss.html).not.toMatch(/<[^>]+\sonerror=/i);
		expect(xss.html).not.toMatch(/<[^>]+\sonload=/i);
		expect(xss.html).not.toContain('javascript:');
		expect(xss.html).not.toContain('data:text/html');
		expect(xss.html).toContain('&lt;script&gt;');
		expect(xss.html).toContain('fallback text');
		expect(xss.html).toContain('&lt;UnknownComponent');

		const snippetXss = renderMarkdownDocument('{{snippet:evil}}', {
			snippets: { evil: '<script>alert(1)</script>\n\n**safe bold**' }
		});
		expect(snippetXss.html).not.toContain('<script');
		expect(snippetXss.html).toContain('<strong>safe bold</strong>');

		const publicRendered = renderPublicMarkdownDocument(
			'See [[guides/getting-started|Guide]] and [Admin](/_edit/home).\n\n```kanban\n11111111-1111-4111-8111-111111111111\n```\n\n```note\n22222222-2222-4222-8222-222222222222\n```',
			'docs-ws'
		);
		expect(publicRendered.html).toContain('href="/w/docs-ws/guides/getting-started"');
		expect(publicRendered.html).not.toContain('data-kanban-board-id');
		expect(publicRendered.html).not.toContain('data-note-id');
		expect(publicRendered.html).not.toContain('/_kanban');
		expect(publicRendered.html).not.toContain('/_notes');
		expect(publicRendered.html).not.toContain('/_edit');
	});

	it('C-1: sanitizer restricts raw embed data attrs, normalizes public internal links, and MarkdownContent has no innerHTML sink', async () => {
		const validId = '11111111-1111-4111-8111-111111111111';
		const sanitized = sanitizeRenderedHtml(
			[
				`<div class="wiki-excalidraw" data-drawing-id="${validId}" data-kanban-board-id="${validId}" data-note-id="${validId}" data-excalidraw-source="QUJD">ok</div>`,
				`<div data-drawing-id="&lt;img src=x onerror=alert(1)&gt;" data-kanban-board-id="not-a-uuid" data-note-id="constructor" data-excalidraw-source="&lt;script&gt;alert(1)&lt;/script&gt;" data-diagram-source="bad base64!" data-diagram-url="javascript:alert(1)">bad</div>`
			].join('')
		);
		expect(sanitized).toContain(`data-drawing-id="${validId}"`);
		expect((sanitized.match(/data-drawing-id=/g) ?? []).length).toBe(1);
		expect((sanitized.match(/data-kanban-board-id=/g) ?? []).length).toBe(1);
		expect((sanitized.match(/data-note-id=/g) ?? []).length).toBe(1);
		expect((sanitized.match(/data-excalidraw-source=/g) ?? []).length).toBe(1);
		expect(sanitized).not.toContain('onerror=');
		expect(sanitized).not.toContain('<script');
		expect(sanitized).not.toContain('javascript:');

		const assetId = '22222222-2222-4222-8222-222222222222';
		const publicLinks = sanitizeRenderedHtml(
			[
				'<a href="/docs/../_edit/x">nested traversal</a>',
				'<a href="/%5Fedit/x">encoded</a>',
				'<a href="/_tokens">tokens</a>',
				'<a href="https://docs.example/_edit/home">absolute admin</a>',
				'<a href="https://example.com/safe">safe</a>',
				`<img src="/_api/assets/${assetId}" alt="public asset">`,
				'<img src="/_api/assets/not-a-uuid" alt="bad asset">',
				'<img src="/_api/diagrams/kroki/mermaid/abc_DEF-123" alt="kroki">',
				`<a href="/_api/assets/${assetId}">asset link</a>`,
				'<img src="/docs/../_api/backup">',
				'<img src="/%5Ftokens/x.png" alt="bad">',
				'<img src="https://example.com/a.png" alt="good">'
			].join(''),
			{ publicDocs: true }
		);
		expect(publicLinks).not.toContain('/_edit');
		expect(publicLinks).not.toContain('/_tokens');
		expect(publicLinks).not.toContain('/_api/backup');
		expect(publicLinks).not.toContain('/%5F');
		expect(publicLinks).not.toContain('docs.example/_edit');
		expect(publicLinks).not.toContain('src="/_api/assets/not-a-uuid"');
		expect(publicLinks).toContain('src="/_api/diagrams/kroki/mermaid/abc_DEF-123"');
		expect(publicLinks).toContain('href="https://example.com/safe"');
		expect(publicLinks).toContain('src="https://example.com/a.png"');
		// publicDocs without workspaceSlug must fail closed for local asset URLs.
		expect(publicLinks).not.toContain(`src="/_api/assets/${assetId}"`);
		expect(publicLinks).not.toContain(`href="/_api/assets/${assetId}"`);
		expect(publicLinks).not.toContain('alt="public asset" src=');
		const failClosedEncoded = sanitizeRenderedHtml(
			`<img src="&#47;_api/assets/${assetId}"><a href="/_%61pi/assets/${assetId}">x</a>`,
			{ publicDocs: true }
		);
		expect(failClosedEncoded).not.toContain('/_api/assets/');
		expect(failClosedEncoded).not.toContain('/_%61pi/assets/');
		expect(failClosedEncoded).not.toContain('src=');
		expect(failClosedEncoded).not.toContain('href=');

		const rewrittenAssets = sanitizeRenderedHtml(
			[
				`<p><img src="/_api/assets/${assetId}" alt="asset">`,
				`<a href="/_api/assets/${assetId}">download</a>`,
				`<img src="/_api/assets/${assetId}?v=2#frag" alt="query">`,
				`<a href="https://docs.example/_api/assets/${assetId}?x=1#top">same origin</a>`,
				`<img src="https://evil.example/_api/assets/${assetId}?v=9" alt="external">`,
				`<img src="&#47;_api/assets/${assetId}" alt="entity">`,
				`<img src="/_%61pi/assets/${assetId}" alt="percent"></p>`
			].join(''),
			{ publicDocs: true, workspaceSlug: 'docs-ws', siteOrigin: 'https://docs.example' }
		);
		expect(rewrittenAssets).toContain(`src="/w/docs-ws/_assets/${assetId}"`);
		expect(rewrittenAssets).toContain(`href="/w/docs-ws/_assets/${assetId}"`);
		expect(rewrittenAssets).toContain(`src="/w/docs-ws/_assets/${assetId}?v=2#frag"`);
		expect(rewrittenAssets).toContain(`href="/w/docs-ws/_assets/${assetId}?x=1#top"`);
		expect(rewrittenAssets).toContain(`src="https://evil.example/_api/assets/${assetId}?v=9"`);
		expect(rewrittenAssets).not.toContain(`/w/docs-ws/_assets/${assetId}?v=9`);
		expect(
			(rewrittenAssets.match(new RegExp(`/w/docs-ws/_assets/${assetId}`, 'g')) ?? []).length
		).toBe(6);

		const relativeAssets = sanitizeRenderedHtml(
			[
				`<img src="./_api/assets/${assetId}?v=1" alt="rel">`,
				`<a href="../_api/assets/${assetId}#frag">rel link</a>`
			].join(''),
			{ publicDocs: true, workspaceSlug: 'docs-ws' }
		);
		expect(relativeAssets).toContain(`src="/w/docs-ws/_assets/${assetId}?v=1"`);
		expect(relativeAssets).toContain(`href="/w/docs-ws/_assets/${assetId}#frag"`);

		const inertAssetId = '33333333-3333-4333-8333-333333333333';
		const extractedAssetIds = extractPublicAssetIdsFromRenderedHtml(
			[
				`<a href="https://example.com" title="x href=/_api/assets/${inertAssetId}">link</a>`,
				`<img src="/safe.png" alt="src=/_api/assets/${inertAssetId}" class="href=/_api/assets/${inertAssetId}">`,
				`<img src="/_api/assets/${assetId}" alt="ok" title="src=/_api/assets/${inertAssetId}">`,
				`<a href="/w/docs-ws/_assets/${assetId}?v=2#frag" title="href=/_api/assets/${inertAssetId}">ok</a>`,
				`<img src="https://evil.example/_api/assets/${inertAssetId}">`,
				`<a href="./_api/assets/${assetId}">relative ok</a>`
			].join(''),
			'docs-ws',
			'https://docs.example'
		);
		expect([...extractedAssetIds]).toEqual([assetId]);
		expect(extractedAssetIds.has(inertAssetId)).toBe(false);

		for (const href of [
			'https:/_edit',
			'http:/_tokens',
			'https:/./_edit',
			'https:/%5fedit',
			'https:/../_edit',
			'https:_edit',
			'http:_tokens',
			'HTTPS:/_edit',
			' \thttps:/_edit '
		]) {
			const malformedScheme = sanitizeRenderedHtml(`<a href="${href.trim()}">bad</a>`, {
				publicDocs: true,
				workspaceSlug: 'docs-ws'
			});
			expect(malformedScheme, href).not.toContain('href=');
			expect(malformedScheme, href).not.toContain('_edit');
			expect(malformedScheme, href).not.toContain('_tokens');
		}
		const nonPublicMalformed = sanitizeRenderedHtml(
			'<a href="https:/_edit">bad</a><a href="\u0001https:/_tokens">bad2</a>'
		);
		expect(nonPublicMalformed).not.toContain('href=');

		const bypassAttempts = sanitizeRenderedHtml(
			[
				'<a href="/%2f_edit">a</a>',
				'<a href="/%2f_tokens">b</a>',
				'<a href="/%5c_edit">c</a>',
				'<a href="/docs/../_tokens">d</a>',
				'<a href="/_edit%2f..">e</a>',
				'<a href="https://docs.example/\\_edit">f</a>',
				'<a href="//evil.example/_edit">g</a>',
				'<img src="/_api/assets/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" alt="upper">',
				'<a href="https://example.com/safe?q=%2f">query slash</a>'
			].join(''),
			{ publicDocs: true, workspaceSlug: 'docs-ws' }
		);
		expect(bypassAttempts).not.toContain('/_edit');
		expect(bypassAttempts).not.toContain('/_tokens');
		expect(bypassAttempts).not.toContain('evil.example');
		expect(bypassAttempts).not.toContain('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA');
		expect(bypassAttempts).toContain('href="https://example.com/safe?q=%2f"');
		expect(bypassAttempts).toContain('query slash');

		const source = await readFile(path.resolve('src/lib/components/wiki/MarkdownContent.svelte'), 'utf8');
		expect(source).not.toContain('innerHTML');
		expect(source).toContain('textContent');
		expect(source).toContain('replaceChildren');
		expect(source).toContain('appendSafeSvg');
		expect(source).toContain("detail.title");
		expect(source).toContain('Excalidraw drawing');
		expect(source).toContain('Mermaid render error');
		expect(source).toContain('hardenSvgElement');
	});

	it('M-2: rejects prototype snippet names and bounds recursive/expansion snippet DoS', () => {
		const protoOutput = renderMarkdownDocument(
			'{{snippet:constructor}} {{snippet:__proto__}} {{snippet:prototype}} <Snippet name="constructor" />',
			{ snippets: { constructor: 'PROTO_SECRET', prototype: 'PROTO_SECRET_2' } }
		);
		expect(protoOutput.html).not.toContain('PROTO_SECRET');
		expect(protoOutput.html).toContain('Missing snippet');

		const cycle = renderMarkdownDocument('{{snippet:a}}', {
			snippets: { a: 'A {{snippet:b}}', b: 'B {{snippet:a}}' }
		});
		expect(cycle.html).toContain('Snippet cycle');

		const chain: Record<string, string> = {};
		for (let i = 0; i < 25; i++) {
			chain[`level-${i}`] = `LEVEL${i} {{snippet:level-${i + 1}}}`;
		}
		const deep = renderMarkdownDocument('{{snippet:level-0}}', { snippets: chain });
		expect(deep.html).toContain('LEVEL0');
		expect(deep.html).not.toContain('LEVEL20');

		const manyRefs = Array.from({ length: 150 }, () => '{{snippet:base}}').join(' ');
		const expanded = renderMarkdownDocument(manyRefs, { snippets: { base: 'BASE_CONTENT' } });
		expect(expanded.html).toContain('Snippet expansion limit reached');
		expect((expanded.html.match(/BASE_CONTENT/g) ?? []).length).toBeLessThanOrEqual(100);
	});

	it('parses JSON/YAML OpenAPI 3.x with $ref resolution, circular guards, schemas and code examples', () => {
		const summary = parseOpenApiDocument(SAMPLE_YAML);
		expect(summary.openapi).toBe('3.0.3');
		expect(summary.title).toBe('Petstore API');
		expect(summary.version).toBe('1.2.3');
		expect(summary.servers).toEqual(['https://api.example.com/v1']);
		expect(summary.tags[0]).toEqual({ name: 'Pets', description: 'Pet operations' });
		expect(summary.operations.map((operation) => `${operation.method} ${operation.path}`)).toEqual([
			'GET /pets/{petId}',
			'POST /pets/{petId}'
		]);
		const getOp = summary.operations[0]!;
		expect(getOp.parameters.map((param) => param.name)).toEqual(['petId', 'verbose']);
		expect(getOp.responses[0]?.schema?.properties?.map((prop) => prop.name)).toEqual([
			'id',
			'name',
			'parent'
		]);
		const parent = getOp.responses[0]?.schema?.properties?.find((prop) => prop.name === 'parent');
		expect(parent?.schema.circular).toBe(true);
		expect(summary.schemas.map((schema) => schema.name)).toContain('Pet');

		const jsonSummary = parseOpenApiDocument(
			JSON.stringify({
				openapi: '3.1.0',
				info: { title: 'JSON API', version: '0.1.0' },
				paths: { '/health': { get: { responses: { '200': { description: 'ok' } } } } }
			})
		);
		expect(jsonSummary.operations[0]?.path).toBe('/health');

		const rendered = parseAndRenderOpenApiDocument(SAMPLE_YAML);
		expect(rendered.html).toContain('Petstore API');
		expect(rendered.html).toContain('/pets/{petId}');
		expect(rendered.html).toContain('Get a pet');
		expect(rendered.html).toContain('cURL');
		expect(rendered.html).toContain('JavaScript');
		expect(rendered.html).toContain('Python');
		expect(rendered.html).toContain('curl -X GET');
		expect(rendered.html).toContain('fetch(');
		expect(rendered.html).toContain('requests.request');
		expect(rendered.html).toContain('Pet name');
		expect(rendered.html).toContain('openapi-schema-table');
		expect(rendered.html).not.toContain('<script');
		expect(renderOpenApiDocumentHtml(summary)).toContain('Petstore API');

		expect(() => parseOpenApiDocument('openapi: 2.0\ninfo: {}\npaths: {}')).toThrow(/3\.x/);
		expect(() => parseOpenApiDocument('not: [valid')).toThrow();
		expect(() => parseOpenApiDocument('openapi: 3.0.0\ninfo: {}\npaths: []')).toThrow();
	});

	it('enforces SSRF allowlist/private-address protections for OpenAPI Try-it-out', async () => {
		expect(isPrivateOrReservedAddress('127.0.0.1')).toBe(true);
		expect(isPrivateOrReservedAddress('10.0.0.5')).toBe(true);
		expect(isPrivateOrReservedAddress('172.16.0.1')).toBe(true);
		expect(isPrivateOrReservedAddress('192.168.1.5')).toBe(true);
		expect(isPrivateOrReservedAddress('169.254.169.254')).toBe(true);
		expect(isPrivateOrReservedAddress('::1')).toBe(true);
		expect(isPrivateOrReservedAddress('fc00::1')).toBe(true);
		expect(isPrivateOrReservedAddress('8.8.8.8')).toBe(false);

		const allowed = ['https://api.example.com/v1'];
		expect(validateOpenApiTryItOutTarget('https://api.example.com/v1/pets', allowed).ok).toBe(true);
		expect(isUrlAllowedByBase(new URL('https://api.example.com/v1/pets'), allowed[0]!)).toBe(true);
		expect(isUrlAllowedByBase(new URL('https://api.example.com/v2/pets'), allowed[0]!)).toBe(false);
		for (const blocked of [
			'http://localhost/admin',
			'http://127.0.0.1/admin',
			'http://10.0.0.1/admin',
			'http://169.254.169.254/latest/meta-data',
			'http://[::1]/admin',
			'ftp://api.example.com/v1/pets',
			'https://user:pass@api.example.com/v1/pets',
			'https://evil.example/v1/pets'
		]) {
			expect(validateOpenApiTryItOutTarget(blocked, ['https://api.example.com/v1']).ok).toBe(false);
		}
		expect(
			validateOpenApiTryItOutTarget('https://rebind.example/v1/pets', ['https://rebind.example'])
				.ok
		).toBe(true);
		expect(
			(
				await assertSafeOpenApiTarget(
					'https://rebind.example/v1/pets',
					['https://rebind.example'],
					async () => ['10.0.0.2']
				)
			).ok
		).toBe(false);
		expect(
			(
				await assertSafeOpenApiTarget(
					'https://api.example.com/v1/pets',
					['https://api.example.com/v1'],
					async () => ['93.184.216.34']
				)
			).ok
		).toBe(true);

		await expect(
			tryOpenApiRequest({ targetUrl: 'https://api.example.com/v1/pets' }, { allowedBaseUrls: [] })
		).rejects.toThrow(/not configured/i);

		let fetchCalled = false;
		await expect(
			tryOpenApiRequest(
				{ targetUrl: 'http://127.0.0.1/secret' },
				{
					allowedBaseUrls: ['http://127.0.0.1'],
					fetchImpl: (async () => {
						fetchCalled = true;
						return new Response('nope');
					}) as typeof fetch,
					resolveHost: async () => ['127.0.0.1']
				}
			)
		).rejects.toThrow(/Blocked Try-it-out target/);
		expect(fetchCalled).toBe(false);

		const result = await tryOpenApiRequest(
			{
				targetUrl: 'https://api.example.com/v1/pets',
				method: 'POST',
				headers: { Cookie: 'secret=1', Host: 'evil.test', 'Content-Type': 'application/json' },
				body: '{"name":"Fluffy"}'
			},
			{
				allowedBaseUrls: ['https://api.example.com/v1'],
				resolveHost: async () => ['93.184.216.34'],
				fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
					const headers = new Headers(init?.headers);
					expect(headers.get('cookie')).toBeNull();
					expect(headers.get('host')).toBeNull();
					expect(headers.get('content-type')).toBe('application/json');
					expect(init?.redirect).toBe('manual');
					return new Response('{"ok":true}', {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}) as typeof fetch
			}
		);
		expect(result).toEqual({
			status: 200,
			contentType: 'application/json',
			body: '{"ok":true}',
			truncated: false
		});

		await expect(
			tryOpenApiRequest(
				{ targetUrl: 'https://api.example.com/v1/pets' },
				{
					allowedBaseUrls: ['https://api.example.com/v1'],
					resolveHost: async () => ['93.184.216.34'],
					fetchImpl: (async () =>
						new Response(null, {
							status: 302,
							headers: { location: 'http://127.0.0.1/secret' }
						})) as typeof fetch
				}
			)
		).rejects.toThrow(/redirect/i);

		const truncated = await tryOpenApiRequest(
			{ targetUrl: 'https://api.example.com/v1/pets' },
			{
				allowedBaseUrls: ['https://api.example.com/v1'],
				resolveHost: async () => ['93.184.216.34'],
				maxResponseBytes: 128,
				fetchImpl: (async () => new Response('x'.repeat(500))) as typeof fetch
			}
		);
		expect(truncated.truncated).toBe(true);
		expect(truncated.body.length).toBe(128);
	});

	it('M-5: derives OpenAPI auth, escapes generated cURL/Python examples, caps large specs and blocks prototype traversal', () => {
		const authDoc = {
			openapi: '3.0.3',
			info: { title: 'Auth API', version: '1.0.0' },
			security: [{ bearerAuth: [] }],
			components: {
				securitySchemes: {
					bearerAuth: { type: 'http', scheme: 'bearer' },
					apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' }
				}
			},
			paths: {
				'/bearer': { get: { responses: { '200': { description: 'ok' } } } },
				'/key': {
					post: {
						security: [{ apiKeyAuth: [] }],
						responses: { '200': { description: 'ok' } }
					}
				},
				'/none': {
					delete: {
						security: [],
						responses: { '200': { description: 'ok' } }
					}
				}
			}
		};
		const authSummary = parseOpenApiDocument(authDoc);
		expect(authSummary.operations.map((operation) => operation.auth)).toEqual([
			'bearer',
			'api-key',
			'none'
		]);

		const escapingDoc = {
			openapi: '3.0.3',
			info: { title: 'Escaping API', version: '1.0.0' },
			servers: [{ url: 'https://api.example.com/v1' }],
			paths: {
				"/o'reilly": {
					get: {
						parameters: [
							{ name: "X-'Injected", in: 'header', schema: { type: 'string' } },
							{ name: "q'name", in: 'query', schema: { type: 'string' } }
						],
						responses: { '200': { description: 'ok' } }
					}
				}
			}
		};
		const escapingSummary = parseOpenApiDocument(escapingDoc);
		const examples = buildOpenApiCodeExamples(
			escapingDoc as Record<string, unknown>,
			escapingSummary.operations[0]!,
			escapingSummary
		);
		expect(examples.curl).toContain("o'\\''reilly");
		expect(examples.curl).toContain("X-'\\''Injected");
		expect(examples.python).toContain("https://api.example.com/v1/o'reilly?q'name=sample");
		expect(examples.python).toContain('"X-\'Injected": "sample"');
		expect(examples.javascript).toContain("o'reilly");

		const manyPaths: Record<string, unknown> = {};
		for (let i = 0; i < 201; i++) {
			manyPaths[`/path-${i}`] = { get: { responses: { '200': { description: 'ok' } } } };
		}
		expect(() =>
			parseOpenApiDocument({
				openapi: '3.0.3',
				info: { title: 'Too many', version: '1.0.0' },
				paths: manyPaths
			})
		).toThrow(/maximum operation count/);

		const manyProps: Record<string, unknown> = {};
		for (let i = 0; i < 101; i++) manyProps[`prop${i}`] = { type: 'string' };
		expect(() =>
			parseOpenApiDocument({
				openapi: '3.0.3',
				info: { title: 'Too many props', version: '1.0.0' },
				paths: {
					'/x': {
						get: {
							responses: {
								'200': {
									description: 'ok',
									content: {
										'application/json': {
											schema: { type: 'object', properties: manyProps }
										}
									}
								}
							}
						}
					}
				}
			})
		).toThrow(/maximum property count/);
		expect(() => parseOpenApiDocument('x'.repeat(1_000_001))).toThrow(/size limit/);
		const protoSummary = parseOpenApiDocument({
			openapi: '3.0.3',
			info: { title: 'Proto', version: '1.0.0' },
			paths: {
				'/x': {
					get: {
						responses: {
							'200': {
								description: 'ok',
								content: {
									'application/json': {
										schema: { $ref: '#/__proto__/polluted' }
									}
								}
							}
						}
					}
				}
			}
		});
		expect(JSON.stringify(protoSummary)).not.toContain('[object');
		expect(JSON.stringify(protoSummary)).toContain('Unresolved reference');

		const chainSchemas: Record<string, unknown> = {};
		for (let i = 0; i < 20; i++) {
			chainSchemas[`Chain${i}`] =
				i === 19
					? { type: 'object', properties: { leaf: { type: 'string' } } }
					: { $ref: `#/components/schemas/Chain${i + 1}` };
		}
		const deepRefSummary = parseOpenApiDocument({
			openapi: '3.0.3',
			info: { title: 'Deep refs', version: '1.0.0' },
			components: { schemas: chainSchemas },
			paths: {
				'/deep': {
					get: {
						responses: {
							'200': {
								description: 'ok',
								content: {
									'application/json': {
										schema: { $ref: '#/components/schemas/Chain0' }
									}
								}
							}
						}
					}
				}
			}
		});
		expect(
			deepRefSummary.operations[0]?.responses[0]?.schema?.description
		).toContain('Max schema depth reached');

		const chainedPaths: Record<string, unknown> = {};
		for (let i = 0; i < 30; i++) {
			chainedPaths[`Path${i}`] =
				i === 29
					? { '/too-deep': { get: { responses: { '200': { description: 'ok' } } } } }
					: { $ref: `#/components/Path${i + 1}` };
		}
		const cappedPathSummary = parseOpenApiDocument({
			openapi: '3.0.3',
			info: { title: 'Capped path refs', version: '1.0.0' },
			components: { Path0: { $ref: '#/components/Path1' }, ...chainedPaths },
			paths: { $ref: '#/components/Path0' }
		});
		expect(cappedPathSummary.operations).toEqual([]);
	});

	it('H-1: blocks IPv4-mapped/compatible/NAT64/6to4/Teredo SSRF targets, pins DNS, trusts only env allowlist and rate limits', async () => {
		for (const blocked of [
			'::ffff:127.0.0.1',
			'::ffff:169.254.169.254',
			'::ffff:7f00:1',
			'::ffff:a9fe:a9fe',
			'[::ffff:7f00:1]',
			'::127.0.0.1',
			'64:ff9b::7f00:1',
			'64:ff9b::a9fe:a9fe',
			'::ffff:0:7f00:1',
			'::ffff:0:a9fe:a9fe',
			'127.1',
			'2130706433',
			'0x7f000001',
			'0177.0.0.1',
			'017700000001',
			'999.1.1.1',
			'127.0.0.1.',
			'127.0.0.1.x',
			'127.0.0.1.example',
			'2002:7f00:1::',
			'2001:0:4136:e378:8000:63bf:80ff:ffff',
			'fc00::1',
			'fd12:3456::1',
			'fe80::1',
			'ff02::1',
			'100::1',
			'2001:db8::1'
		]) {
			expect(isPrivateOrReservedAddress(blocked), blocked).toBe(true);
		}
		expect(isPrivateOrReservedAddress('2606:4700:4700::1111')).toBe(false);
		expect(isPrivateOrReservedAddress('::ffff:8.8.8.8')).toBe(false);
		expect(isPrivateOrReservedAddress('8.8.8.8.nip.io')).toBe(false);
		expect(isPrivateOrReservedAddress('1.2.3.4.example.com')).toBe(false);
		expect(
			validateOpenApiTryItOutTarget('https://8.8.8.8.nip.io/', ['https://8.8.8.8.nip.io'])
				.ok
		).toBe(true);
		expect(
			validateOpenApiTryItOutTarget('http://[::ffff:127.0.0.1]/latest/meta-data', [
				'http://[::ffff:127.0.0.1]'
			]).ok
		).toBe(false);
		expect(
			validateOpenApiTryItOutTarget('http://[::ffff:a9fe:a9fe]/latest/meta-data', [
				'http://[::ffff:a9fe:a9fe]'
			]).ok
		).toBe(false);
		for (const nonCanonical of [
			'http://127.1/',
			'http://2130706433/',
			'http://0x7f000001/',
			'http://0177.0.0.1/'
		]) {
			expect(validateOpenApiTryItOutTarget(nonCanonical, [nonCanonical.slice(0, -1)]).ok, nonCanonical).toBe(false);
		}
		for (const bypassTarget of [
			'https://api.example.com/v1/..%2fadmin',
			'https://api.example.com/v1/%2fadmin',
			'https://api.example.com/v1/..%5cadmin',
			'https://api.example.com/v1/%2e%2e/admin',
			'https://api.example.com/v1/%252e%252e/admin'
		]) {
			expect(
				isUrlAllowedByBase(new URL(bypassTarget), 'https://api.example.com/v1'),
				bypassTarget
			).toBe(false);
			expect(
				validateOpenApiTryItOutTarget(bypassTarget, ['https://api.example.com/v1']).ok,
				bypassTarget
			).toBe(false);
		}
		expect(isUrlAllowedByBase(new URL('https://api.example.com/v1/pets'), 'https://api.example.com/v1')).toBe(true);

		let resolveCalls = 0;
		const pinned = await assertSafeOpenApiTarget(
			'https://rebind.example/v1/pets',
			['https://rebind.example'],
			async () => {
				resolveCalls += 1;
				return ['93.184.216.34'];
			}
		);
		expect(resolveCalls).toBe(1);
		expect(pinned.ok).toBe(true);
		if (pinned.ok) expect(pinned.addresses).toEqual(['93.184.216.34']);
		const pinnedLookup = createPinnedLookup(['93.184.216.34']);
		const lookupResult = await new Promise<{ address: unknown; error: unknown }>((resolve) => {
			pinnedLookup('rebind.example', {}, (error, address) => resolve({ error, address }));
		});
		expect(lookupResult.error).toBeNull();
		expect(lookupResult.address).toBe('93.184.216.34');

		const dualLookup = createPinnedLookup(['127.0.0.1', '::1', 'invalid']);
		const twoArgResult = await new Promise<{
			error: unknown;
			address: unknown;
			family: unknown;
		}>((resolve) => {
			dualLookup('rebind.example', (error, address, family) =>
				resolve({ error, address, family })
			);
		});
		expect(twoArgResult).toMatchObject({ error: null, address: '127.0.0.1', family: 4 });
		const familyFiltered = await new Promise<{ error: unknown; address: unknown; family: unknown }>(
			(resolve) => {
				dualLookup('rebind.example', { family: 6 }, (error, address, family) =>
					resolve({ error, address, family })
				);
			}
		);
		expect(familyFiltered).toMatchObject({ error: null, address: '::1', family: 6 });
		const allFamilyFiltered = await new Promise<{ error: unknown; address: unknown }>(
			(resolve) => {
				dualLookup('rebind.example', { all: true, family: 4 }, (error, address) =>
					resolve({ error, address })
				);
			}
		);
		expect(allFamilyFiltered).toEqual({
			error: null,
			address: [{ address: '127.0.0.1', family: 4 }]
		});
		const noFamilyMatch = await new Promise<{ error: unknown }>((resolve) => {
			createPinnedLookup(['127.0.0.1'])(
				'rebind.example',
				{ family: 6 },
				(error) => resolve({ error })
			);
		});
		expect(noFamilyMatch.error).toBeInstanceOf(Error);

		const timingOut = await assertSafeOpenApiTarget(
			'https://slow.example/v1/pets',
			['https://slow.example'],
			() => new Promise<string[]>(() => {}),
			20
		);
		expect(timingOut.ok).toBe(false);
		if (!timingOut.ok) expect(timingOut.reason).toMatch(/timed out/i);

		const previousOperatorAllowlist = process.env.OPENAPI_ALLOWED_BASE_URLS;
		try {
			delete process.env.OPENAPI_ALLOWED_BASE_URLS;
			expect(getConfiguredOpenApiAllowedBaseUrls(['https://api.example.com/v1'])).toEqual([]);
			process.env.OPENAPI_ALLOWED_BASE_URLS = 'https://api.example.com/v1,https://other.example';
			expect(getConfiguredOpenApiAllowedBaseUrls([])).toEqual([
				'https://api.example.com/v1',
				'https://other.example'
			]);
			expect(
				getConfiguredOpenApiAllowedBaseUrls([
					'https://evil.example',
					'https://api.example.com/v1/pets',
					'https://api.example.com/v1/..%2fadmin',
					'https://api.example.com'
				])
			).toEqual(['https://api.example.com/v1/pets']);
		} finally {
			if (previousOperatorAllowlist === undefined) delete process.env.OPENAPI_ALLOWED_BASE_URLS;
			else process.env.OPENAPI_ALLOWED_BASE_URLS = previousOperatorAllowlist;
		}

		resetOpenApiTryRateLimits();
		consumeOpenApiTryCoarseSlot('unit-coarse', 2);
		consumeOpenApiTryCoarseSlot('unit-coarse', 2);
		expect(() => consumeOpenApiTryCoarseSlot('unit-coarse', 2)).toThrow(/rate limit/i);
		resetOpenApiTryRateLimits();
		const okFetch = (async () =>
			new Response('ok', { status: 200 })) as unknown as typeof fetch;
		for (let index = 0; index < 20; index++) {
			await tryOpenApiRequest(
				{ targetUrl: 'https://api.example.com/v1/pets' },
				{
					allowedBaseUrls: ['https://api.example.com/v1'],
					resolveHost: async () => ['93.184.216.34'],
					fetchImpl: okFetch,
					rateLimitKey: 'rate-limit-test'
				}
			);
		}
		await expect(
			tryOpenApiRequest(
				{ targetUrl: 'https://api.example.com/v1/pets' },
				{
					allowedBaseUrls: ['https://api.example.com/v1'],
					resolveHost: async () => ['93.184.216.34'],
					fetchImpl: okFetch,
					rateLimitKey: 'rate-limit-test'
				}
			)
		).rejects.toThrow(/rate limit/i);
		resetOpenApiTryRateLimits();

		const slowFetch = (async () =>
			new Promise<Response>((resolve) => {
				setTimeout(() => resolve(new Response('ok', { status: 200 })), 25);
			})) as unknown as typeof fetch;
		const first = tryOpenApiRequest(
			{ targetUrl: 'https://api.example.com/v1/pets' },
			{
				allowedBaseUrls: ['https://api.example.com/v1'],
				resolveHost: async () => ['93.184.216.34'],
				fetchImpl: slowFetch,
				rateLimitKey: 'concurrency-test'
			}
		);
		const second = tryOpenApiRequest(
			{ targetUrl: 'https://api.example.com/v1/pets' },
			{
				allowedBaseUrls: ['https://api.example.com/v1'],
				resolveHost: async () => ['93.184.216.34'],
				fetchImpl: slowFetch,
				rateLimitKey: 'concurrency-test'
			}
		);
		await expect(
			tryOpenApiRequest(
				{ targetUrl: 'https://api.example.com/v1/pets' },
				{
					allowedBaseUrls: ['https://api.example.com/v1'],
					resolveHost: async () => ['93.184.216.34'],
					fetchImpl: slowFetch,
					rateLimitKey: 'concurrency-test'
				}
			)
		).rejects.toThrow(/concurrency limit/i);
		await Promise.all([first, second]);
		resetOpenApiTryRateLimits();

		await expect(
			tryOpenApiRequest(
				{
					targetUrl: 'https://api.example.com/v1/pets',
					method: 'POST',
					body: 'x'.repeat(300 * 1024)
				},
				{
					allowedBaseUrls: ['https://api.example.com/v1'],
					resolveHost: async () => ['93.184.216.34'],
					fetchImpl: okFetch
				}
			)
		).rejects.toThrow(/too large/i);
	});
});

describe.skipIf(!hasTestDatabaseUrl())('Phase 5 public docs integration (PostgreSQL)', () => {
	const otherWorkspace = 'docs-other';
	let importedManifest: ReturnType<typeof requireDocsManifest>;
	const publicAssetBytes = Buffer.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
		0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
		0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89
	]);
	let assetsTempDir = '';
	let previousAssetsDir: string | undefined;
	let publicAssetId = '';
	let unreferencedAssetId = '';
	let privateAssetId = '';
	let excludedAssetId = '';
	let otherAssetId = '';
	let snippetAssetId = '';
	let encodedEntityAssetId = '';
	let encodedPercentAssetId = '';
	let queryAssetId = '';
	let codeMentionAssetId = '';
	let commentMentionAssetId = '';
	let proseMentionAssetId = '';
	let brandAssetId = '';
	let brandFaviconAssetId = '';
	let inertAttrAssetId = '';
	let cachePageAssetId = '';
	let cacheSnippetAssetId = '';
	let cacheBrandAssetId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: otherWorkspace,
			name: 'Other Docs Workspace',
			description: 'Another tenant',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		await insertWorkspace({
			slug: 'docs-empty',
			name: 'Empty Docs Workspace',
			description: 'No public pages here',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		const now = new Date().toISOString();
		await insertFolder({
			workspaceId: 'default',
			path: 'secret',
			label: 'Secret Folder',
			icon: 'secret-icon',
			now
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/public-guide',
			title: 'Public Guide',
			description: 'Guide for agents and humans',
			icon: '',
			content: [
				'# Public Guide',
				'',
				'PUBLIC_GUIDE_CONTENT',
				'',
				'<Callout type="tip" title="Pro tip">Callout **safe** body.</Callout>',
				'',
				'<Steps><Step title="First">Do first</Step><Step title="Second">Do second</Step></Steps>',
				'',
				'<Tabs labels="cURL,Python"><Tab label="cURL">curl body</Tab><Tab label="Python">python body</Tab></Tabs>',
				'',
				'<CardGroup><Card title="Guide Card" href="/w/default/docs/api">API card body</Card></CardGroup>',
				'',
				'<Accordion title="FAQ">FAQ answer</Accordion>'
			].join('\n'),
			tags: ['docs'],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/api',
			title: 'API Reference',
			description: 'OpenAPI rendered reference',
			icon: '',
			content: '# API Reference\n\nThis page renders the OpenAPI document.',
			tags: ['api'],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public',
			frontmatter: { openapi: 'petstore' }
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/snippet-page',
			title: 'Snippet Page',
			description: 'Uses reusable snippets',
			icon: '',
			content: '# Snippet Page\n\n{{snippet:install}}\n\n<Snippet name="missing-one" />',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/excluded',
			title: 'Excluded Page',
			description: 'Must be excluded everywhere',
			icon: '',
			content: 'EXCLUDED_PAGE_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'internal/hidden-public',
			title: 'Internal Public',
			description: 'Excluded by prefix rule',
			icon: '',
			content: 'INTERNAL_HIDDEN_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/private-only',
			title: 'Private Only',
			description: 'Private secret',
			icon: '',
			content: 'PRIVATE_ONLY_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'private'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/workspace-only',
			title: 'Workspace Only',
			description: 'Workspace internal',
			icon: '',
			content: 'WORKSPACE_ONLY_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'workspace'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/draft-only',
			title: 'Draft Only',
			description: 'Draft public',
			icon: '',
			content: 'DRAFT_ONLY_CONTENT',
			tags: [],
			publishState: 'draft',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/old-guide',
			title: 'Old Guide',
			description: 'Legacy public page that redirects',
			icon: '',
			content: 'OLD_GUIDE_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'secret/hidden',
			title: 'Secret Hidden',
			description: 'RBAC denied page',
			icon: '',
			content: 'SECRET_HIDDEN_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'workspace'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'secret/allowed',
			title: 'Secret Allowed Child',
			description: 'Allowed child under denied parent folder',
			icon: '',
			content: 'SECRET_ALLOWED_CHILD',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'workspace'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/old-to-private',
			title: 'Old To Private',
			description: 'Redirect fixture with private destination',
			icon: '',
			content: 'OLD_TO_PRIVATE_SOURCE',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/old-to-excluded',
			title: 'Old To Excluded',
			description: 'Redirect fixture with excluded destination',
			icon: '',
			content: 'OLD_TO_EXCLUDED_SOURCE',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: otherWorkspace,
			path: 'docs/public-other',
			title: 'Other Workspace Public',
			description: 'Other tenant page',
			icon: '',
			content: 'OTHER_WORKSPACE_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		importedManifest = requireDocsManifest({
			name: 'Acme Docs',
			description: 'Public docs site',
			branding: {
				name: 'Acme Docs',
				logo: '/logo.svg',
				favicon: '/favicon.svg',
				colors: { primary: '#0ea5e9', accent: '#f59e0b', background: '#ffffff', text: '#111827' }
			},
			theme: { mode: 'light' },
			navigation: {
				tabs: [
					{
						tab: 'Guides',
						groups: [
							{
								group: 'Getting Started',
								pages: ['docs/public-guide', 'docs/excluded']
							}
						]
					},
					{ tab: 'Empty Tab', groups: [] }
				],
				groups: [{ title: 'Reference', pages: [{ path: 'docs/api', title: 'API Reference' }] }]
			},
			versions: [
				{ id: 'v1', label: 'v1', default: true },
				{ id: 'v2', label: 'v2' },
				{ id: 'unused', label: 'unused', pathPrefix: 'unused-prefix' }
			],
			redirects: {
				'docs/old-guide': 'docs/public-guide',
				'docs/private-only': 'docs/public-guide',
				'docs/excluded': 'docs/public-guide',
				'docs/missing-old': 'docs/public-guide',
				'docs/old-to-private': 'docs/private-only',
				'docs/old-to-excluded': 'docs/excluded'
			},
			exclude: ['docs/excluded', 'internal/*'],
			openapi: {
				sources: {
					petstore: { content: SAMPLE_YAML },
					'private-spec': {
						content:
							'openapi: 3.0.3\ninfo:\n  title: Private Spec\n  version: 1.0.0\npaths:\n  /private-secret:\n    get:\n      responses:\n        "200":\n          description: hidden\n'
					}
				},
				tryItOut: true,
				allowedBaseUrls: ['https://api.example.com/v1']
			}
		});
		await saveWorkspaceDocsSnippet(
			{ name: 'install', title: 'Install snippet', content: 'SNIPPET_INSTALL **content**' },
			'default'
		);
		previousAssetsDir = process.env.WIKI_ASSETS_DIR;
		assetsTempDir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-public-assets-'));
		process.env.WIKI_ASSETS_DIR = assetsTempDir;
		const publicAsset = await insertAsset({
			workspaceId: 'default',
			fileName: 'public-asset.png',
			storedName: 'public-asset.png',
			mimeType: 'image/png',
			kind: 'image',
			sizeBytes: publicAssetBytes.length,
			createdAt: now
		});
		const unreferencedAsset = await insertAsset({
			workspaceId: 'default',
			fileName: 'unreferenced.png',
			storedName: 'unreferenced.png',
			mimeType: 'image/png',
			kind: 'image',
			sizeBytes: publicAssetBytes.length,
			createdAt: now
		});
		const privateAsset = await insertAsset({
			workspaceId: 'default',
			fileName: 'private.png',
			storedName: 'private.png',
			mimeType: 'image/png',
			kind: 'image',
			sizeBytes: publicAssetBytes.length,
			createdAt: now
		});
		const excludedAsset = await insertAsset({
			workspaceId: 'default',
			fileName: 'excluded.png',
			storedName: 'excluded.png',
			mimeType: 'image/png',
			kind: 'image',
			sizeBytes: publicAssetBytes.length,
			createdAt: now
		});
		const otherAsset = await insertAsset({
			workspaceId: otherWorkspace,
			fileName: 'other.png',
			storedName: 'other.png',
			mimeType: 'image/png',
			kind: 'image',
			sizeBytes: publicAssetBytes.length,
			createdAt: now
		});
		const extraAssets = await Promise.all(
			[
				'snippet-asset.png',
				'encoded-entity.png',
				'encoded-percent.png',
				'query-asset.png',
				'code-mention.png',
				'comment-mention.png',
				'prose-mention.png',
				'brand-asset.png',
				'brand-favicon.png',
				'inert-attr.png',
				'cache-page.png',
				'cache-snippet.png',
				'cache-brand.png'
			].map((name) =>
				insertAsset({
					workspaceId: 'default',
					fileName: name,
					storedName: name,
					mimeType: 'image/png',
					kind: 'image',
					sizeBytes: publicAssetBytes.length,
					createdAt: now
				})
			)
		);
		publicAssetId = publicAsset.id;
		unreferencedAssetId = unreferencedAsset.id;
		privateAssetId = privateAsset.id;
		excludedAssetId = excludedAsset.id;
		otherAssetId = otherAsset.id;
		snippetAssetId = extraAssets[0]!.id;
		encodedEntityAssetId = extraAssets[1]!.id;
		encodedPercentAssetId = extraAssets[2]!.id;
		queryAssetId = extraAssets[3]!.id;
		codeMentionAssetId = extraAssets[4]!.id;
		commentMentionAssetId = extraAssets[5]!.id;
		proseMentionAssetId = extraAssets[6]!.id;
		brandAssetId = extraAssets[7]!.id;
		brandFaviconAssetId = extraAssets[8]!.id;
		inertAttrAssetId = extraAssets[9]!.id;
		cachePageAssetId = extraAssets[10]!.id;
		cacheSnippetAssetId = extraAssets[11]!.id;
		cacheBrandAssetId = extraAssets[12]!.id;
		for (const name of [
			'public-asset.png',
			'unreferenced.png',
			'private.png',
			'excluded.png',
			'other.png',
			'snippet-asset.png',
			'encoded-entity.png',
			'encoded-percent.png',
			'query-asset.png',
			'code-mention.png',
			'comment-mention.png',
			'prose-mention.png',
			'brand-asset.png',
			'brand-favicon.png',
			'inert-attr.png',
			'cache-page.png',
			'cache-snippet.png',
			'cache-brand.png'
		]) {
			await writeFile(path.join(assetsTempDir, name), publicAssetBytes);
		}
		await insertPage({
			workspaceId: 'default',
			path: 'docs/assets',
			title: 'Asset Docs',
			description: 'Public docs referencing an uploaded asset',
			icon: '',
			content: [
				'# Asset Docs',
				'',
				`![Public asset](/_api/assets/${publicAssetId})`,
				'',
				`<a href="/_api/assets/${publicAssetId}">Download asset</a>`
			].join('\n'),
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/private-asset',
			title: 'Private Asset Page',
			description: 'References an asset from a private page',
			icon: '',
			content: `![Private](/_api/assets/${privateAssetId})`,
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'private'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'internal/asset-page',
			title: 'Excluded Asset Page',
			description: 'References an asset from an excluded page',
			icon: '',
			content: `![Excluded](/_api/assets/${excludedAssetId})`,
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: otherWorkspace,
			path: 'docs/other-asset',
			title: 'Other Workspace Asset',
			description: 'References an asset from another workspace',
			icon: '',
			content: `![Other](/_api/assets/${otherAssetId})`,
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await saveWorkspaceDocsSnippet(
			{
				name: 'asset-snippet',
				title: 'Asset snippet',
				content: `![Snippet asset](/_api/assets/${snippetAssetId})`
			},
			'default'
		);
		await insertPage({
			workspaceId: 'default',
			path: 'docs/asset-snippet',
			title: 'Snippet Asset Page',
			description: 'References an asset through an expanded snippet',
			icon: '',
			content: '# Snippet Asset\n\n{{snippet:asset-snippet}}',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/asset-encoded-entity',
			title: 'Encoded Entity Asset Page',
			description: 'References an asset through an HTML entity',
			icon: '',
			content: `![Encoded entity](&#47;_api/assets/${encodedEntityAssetId})`,
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/asset-encoded-percent',
			title: 'Encoded Percent Asset Page',
			description: 'References an asset through percent encoding',
			icon: '',
			content: `![Encoded percent](/_%61pi/assets/${encodedPercentAssetId})`,
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/asset-query',
			title: 'Query Asset Page',
			description: 'References an asset with query and hash',
			icon: '',
			content: `![Query](/_api/assets/${queryAssetId}?v=2#frag)`,
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/asset-mentions',
			title: 'Asset Mentions Page',
			description: 'Mentions asset URLs in non-rendered contexts',
			icon: '',
			content: [
				'# Mentions',
				'',
				'```',
				`/_api/assets/${codeMentionAssetId}`,
				'```',
				'',
				`<!-- /_api/assets/${commentMentionAssetId} -->`,
				'',
				`Prose mention /_api/assets/${proseMentionAssetId} here.`
			].join('\n'),
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/asset-inert-attributes',
			title: 'Inert Asset Attributes Page',
			description: 'Asset-looking text inside inert attributes must not authorize',
			icon: '',
			content: [
				'# Inert attributes',
				'',
				`<a href="https://example.com" title="href=/_api/assets/${inertAttrAssetId}">link</a>`,
				`<img src="/safe.png" alt="src=/_api/assets/${inertAttrAssetId}" class="src=/_api/assets/${inertAttrAssetId}">`,
				`[markdown link](https://example.com "src=/_api/assets/${inertAttrAssetId}")`,
				`[markdown title](https://example.com "href=/_api/assets/${inertAttrAssetId}")`
			].join('\n'),
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		// Import in beforeAll so each DB test is independently runnable via -t.
		await importWorkspaceDocsManifest('default', importedManifest);
	});

	afterAll(async () => {
		if (assetsTempDir) {
			if (previousAssetsDir === undefined) delete process.env.WIKI_ASSETS_DIR;
			else process.env.WIKI_ASSETS_DIR = previousAssetsDir;
			await rm(assetsTempDir, { recursive: true, force: true }).catch(() => undefined);
		}
		await closeTestDatabase();
	});

	it('imports/exports validated docs manifests with permission-scoped service and rejects invalid input', async () => {
		const saved = await importWorkspaceDocsManifest('default', importedManifest);
		expect(saved.branding?.name).toBe('Acme Docs');
		expect((await exportWorkspaceDocsManifest('default')).name).toBe('Acme Docs');
		expect((await getWorkspaceDocsManifest('default')).branding?.colors?.primary).toBe('#0ea5e9');
		const exported = await exportWorkspaceDocsManifest('default');
		expect(exported.navigation?.tabs?.[0]?.tab).toBe('Guides');
		expect(exported.versions).toHaveLength(3);

		await expect(
			importWorkspaceDocsManifest('default', {
				branding: { colors: { primary: 'red' } },
				redirects: [{ from: 'old', to: 'https://evil.example' }]
			})
		).rejects.toThrow(/Invalid docs.json manifest/);
		expect((await exportWorkspaceDocsManifest('default')).branding?.colors?.primary).toBe('#0ea5e9');

		await expect(
			importWorkspaceDocsManifest('default', {
				openapi: {
					content: { openapi: '2.0', info: { title: 'Legacy', version: '1' }, paths: {} }
				}
			})
		).rejects.toThrow(/OpenAPI/i);
		await expect(
			importWorkspaceDocsManifest('default', {
				openapi: { sources: { bad: { content: { foo: 'bar' } } } }
			})
		).rejects.toThrow(/OpenAPI/i);
		expect((await exportWorkspaceDocsManifest('default')).branding?.colors?.primary).toBe('#0ea5e9');
		const validObjectManifest = await importWorkspaceDocsManifest('default', {
			name: 'Valid Object Manifest',
			openapi: {
				content: {
					openapi: '3.0.3',
					info: { title: 'Object API', version: '1.0.0' },
					paths: {}
				}
			}
		});
		expect(validObjectManifest.openapi?.content).toMatchObject({ openapi: '3.0.3' });
		await importWorkspaceDocsManifest('default', importedManifest);

		await expect(
			importWorkspaceDocsManifest('does-not-exist', { name: 'Nope' })
		).rejects.toThrow(/not found/i);
	});

	it('applies manifest navigation, versions, redirects, excludes, theming, snippets, OpenAPI, and SEO', async () => {
		const shell = await getPublicDocsShell('default');
		expect(shell).not.toBeNull();
		expect(shell!.branding.name).toBe('Acme Docs');
		expect(shell!.branding.colors.primary).toBe('#0ea5e9');
		expect(shell!.branding.logo).toBe('/logo.svg');
		expect('manifest' in shell!).toBe(false);
		expect(JSON.stringify(shell)).not.toContain('allowedBaseUrls');
		expect(JSON.stringify(shell)).not.toContain('docs/excluded');
		expect(JSON.stringify(shell)).not.toContain('redirects');
		expect(JSON.stringify(shell)).not.toContain('private-spec');
		expect(JSON.stringify(shell)).not.toContain('Other Docs Workspace');
		expect(JSON.stringify(shell)).not.toContain('Empty Tab');
		expect(JSON.stringify(shell)).not.toContain('unused');
		expect(shell!.tabs[0]?.title).toBe('Guides');
		expect(shell!.groups.map((group) => group.title)).toContain('Getting Started');
		expect(shell!.groups.find((group) => group.title === 'Getting Started')?.pages[0]?.path).toBe(
			'docs/public-guide'
		);
		const allNavPaths = shell!.groups.flatMap((group) => group.pages.map((item) => item.path));
		expect(allNavPaths).toContain('docs/api');
		expect(allNavPaths).toContain('docs/snippet-page');
		expect(allNavPaths).not.toContain('docs/excluded');
		expect(allNavPaths).not.toContain('internal/hidden-public');
		expect(allNavPaths).not.toContain('docs/private-only');
		expect(allNavPaths).not.toContain('docs/workspace-only');
		expect(allNavPaths).not.toContain('docs/draft-only');
		expect(shell!.versions.map((version) => version.label)).toEqual(['v1', 'v2']);
		expect(await getPublicDocsShell('no-such-workspace')).toBeNull();
		expect(await getPublicDocsShell('docs-empty')).toBeNull();
		expect(await getPublicDocsHomePath('docs-empty')).toBeNull();
		expect(await getPublicDocsHomePath('default')).toBe('home');
		expect(
			'workspaceName' in shell! || 'description' in shell! || 'homePath' in shell!
		).toBe(false);
		const workspaceSummary = await findWorkspaceBySlug('default');
		expect(workspaceSummary).not.toBeNull();
		expect('docsManifest' in workspaceSummary!).toBe(false);

		const publicPages = await getPublicPages('default');
		const paths = publicPages.map((page) => page.path);
		expect(paths).toEqual(expect.arrayContaining(['docs/public-guide', 'docs/api', 'docs/snippet-page']));
		expect(paths).not.toContain('docs/excluded');
		expect(paths).not.toContain('internal/hidden-public');
		expect(paths).not.toContain('docs/private-only');
		expect(paths).not.toContain('docs/workspace-only');
		expect(paths).not.toContain('docs/draft-only');
		expect(await getPublicPageMarkdown('docs/public-guide', 'default')).toContain('PUBLIC_GUIDE_CONTENT');
		expect(await getPublicPageMarkdown('docs/excluded', 'default')).toBeNull();
		expect(await findPublicDocsRedirect('docs/old-guide', 'default')).toBe('docs/public-guide');
		expect(await findPublicDocsRedirect('docs/public-guide', 'default')).toBeNull();
		expect(await findPublicDocsRedirect('docs/private-only', 'default')).toBeNull();
		expect(await findPublicDocsRedirect('docs/excluded', 'default')).toBeNull();
		expect(await findPublicDocsRedirect('docs/missing-old', 'default')).toBeNull();
		expect(await findPublicDocsRedirect('docs/old-to-private', 'default')).toBeNull();
		expect(await findPublicDocsRedirect('docs/old-to-excluded', 'default')).toBeNull();

		const pageResult = await loadPublicDocsPage('default', 'docs/public-guide', {
			origin: 'https://docs.example'
		});
		expect(pageResult?.page).toBeDefined();
		const page = pageResult!.page!;
		expect(page.html).toContain('PUBLIC_GUIDE_CONTENT');
		expect(page.html).toContain('mdx-callout');
		expect(page.html).toContain('mdx-steps');
		expect(page.html).toContain('mdx-tabs');
		expect(page.html).toContain('mdx-card-group');
		expect(page.html).toContain('mdx-accordion');
		expect(page.meta.canonicalUrl).toBe('https://docs.example/w/default/docs/public-guide');
		expect(page.meta.ogType).toBe('article');
		expect(page.meta.ogUrl).toBe('https://docs.example/w/default/docs/public-guide');
		expect(page.meta.ogSiteName).toBe('Acme Docs');
		expect(page.meta.twitterCard).toBe('summary');
		expect(page.meta.title).toContain('Public Guide');
		expect(page.meta.description).toContain('Guide for agents');
		expect(page.meta.canonicalUrl).not.toContain('PRIVATE');
		expect(JSON.stringify(page)).not.toContain('allowedBaseUrls');
		expect(JSON.stringify(page)).not.toContain('tryItOut');
		expect(JSON.stringify(page)).not.toContain('redirects');
		expect(JSON.stringify(page)).not.toContain('"manifest"');
		expect('manifest' in page.shell).toBe(false);

		const snippetPage = await loadPublicDocsPage('default', 'docs/snippet-page');
		expect(snippetPage?.page?.html).toContain('SNIPPET_INSTALL');
		expect(snippetPage?.page?.html).toContain('<strong>content</strong>');
		expect(snippetPage?.page?.html).toContain('Missing snippet');
		const regularPage = await getPageDetailByPath('docs/snippet-page', 'default');
		expect(regularPage?.renderedHtml).toContain('SNIPPET_INSTALL');
		expect(regularPage?.renderedHtml).toContain('<strong>content</strong>');

		const versioned = await loadPublicDocsPage('default', 'docs/public-guide', { version: 'v2' });
		expect(versioned?.page?.currentVersionId).toBe('v2');
		expect(versioned?.page?.versions.map((version) => version.id)).toEqual(['v1', 'v2']);
		const defaultVersion = await loadPublicDocsPage('default', 'docs/public-guide');
		expect(defaultVersion?.page?.currentVersionId).toBe('v1');

		const redirectResult = await loadPublicDocsPage('default', 'docs/old-guide');
		expect(redirectResult).toEqual({ redirectTo: '/w/default/docs/public-guide' });
		expect(await loadPublicDocsPage('default', 'docs/old-to-private')).toBeNull();
		expect(await loadPublicDocsPage('default', 'docs/old-to-excluded')).toBeNull();
		for (const blockedPath of [
			'docs/excluded',
			'internal/hidden-public',
			'docs/private-only',
			'docs/workspace-only',
			'docs/draft-only',
			'docs/missing',
			'docs/missing-old'
		]) {
			expect(await loadPublicDocsPage('default', blockedPath)).toBeNull();
		}
		expect(await loadPublicDocsPage('default', 'docs/public-other')).toBeNull();
		expect(await loadPublicDocsPage('no-such-workspace', 'docs/public-guide')).toBeNull();

		const apiPage = await loadPublicDocsPage('default', 'docs/api', {
			origin: 'https://docs.example'
		});
		expect(apiPage?.page?.openapi?.html).toContain('Petstore API');
		expect(apiPage?.page?.openapi?.html).toContain('/pets/{petId}');
		expect(apiPage?.page?.openapi?.html).toContain('cURL');
		expect(apiPage?.page?.openapi?.html).toContain('JavaScript');
		expect(apiPage?.page?.openapi?.html).toContain('Python');
		expect(apiPage?.page?.openapi?.html).toContain('Pet name');
		expect(apiPage?.page?.openapi).not.toHaveProperty('summary');

		// Route loader applies cache headers and redirects / returns page data.
		const headers: Record<string, string> = {};
		const loaded = await loadDocsPage({
			params: { workspace: 'default', path: 'docs/public-guide' },
			url: new URL('https://docs.example/w/default/docs/public-guide'),
			locals: { user: null },
			setHeaders: (value: Record<string, string>) => Object.assign(headers, value)
		} as never);
		expect((loaded as { pageData?: { title?: string } }).pageData?.title).toBe(
			'Public Guide'
		);
		expect(headers['Cache-Control']).toBe(PUBLIC_DOCS_HTML_CACHE_CONTROL);
		expect(headers['Cache-Control']).toMatch(/public/);

		const authHeaders: Record<string, string> = {};
		const authLoaded = await loadDocsPage({
			params: { workspace: 'default', path: 'docs/public-guide' },
			url: new URL('https://docs.example/w/default/docs/public-guide'),
			locals: { user: { id: 'user-1', name: 'Alice Admin', email: 'alice@example.com', role: 'admin' } },
			setHeaders: (value: Record<string, string>) => Object.assign(authHeaders, value)
		} as never);
		expect(authHeaders['Cache-Control']).toBe('private, no-store');
		expect(authHeaders['Vary']).toBe('Accept, Cookie');
		expect(JSON.stringify(authLoaded)).not.toContain('alice@example.com');
		expect(JSON.stringify(authLoaded)).not.toContain('Alice Admin');

		const redirectHeaders: Record<string, string> = {};
		await expect(
			loadDocsPage({
				params: { workspace: 'default', path: 'docs/old-guide' },
				url: new URL('https://docs.example/w/default/docs/old-guide'),
				locals: { user: null },
				setHeaders: (value: Record<string, string>) => Object.assign(redirectHeaders, value)
			} as never)
		).rejects.toMatchObject({ status: 308, location: '/w/default/docs/public-guide' });
		expect(redirectHeaders['Cache-Control']).toBe('no-store');
		await expect(
			loadDocsPage({
				params: { workspace: 'default', path: 'docs/private-only' },
				url: new URL('https://docs.example/w/default/docs/private-only'),
				locals: { user: null },
				setHeaders: () => undefined
			} as never)
		).rejects.toMatchObject({ status: 404 });
		await expect(
			loadDocsPage({
				params: { workspace: 'default', path: 'docs/excluded' },
				url: new URL('https://docs.example/w/default/docs/excluded'),
				locals: { user: null },
				setHeaders: () => undefined
			} as never)
		).rejects.toMatchObject({ status: 404 });
	});

	it('serves anonymous public assets only when referenced by exposed public docs', async () => {
		const page = await loadPublicDocsPage('default', 'docs/assets');
		expect(page?.page?.html).toContain(`src="/w/default/_assets/${publicAssetId}"`);
		expect(page?.page?.html).toContain(`href="/w/default/_assets/${publicAssetId}"`);
		expect(page?.page?.html).not.toContain(`src="/_api/assets/${publicAssetId}"`);

		const publicBinary = await readPublicAssetBinary('default', publicAssetId);
		expect(publicBinary).not.toBeNull();
		expect(Buffer.from(publicBinary!.bytes)).toEqual(publicAssetBytes);
		for (const blockedId of [
			unreferencedAssetId,
			privateAssetId,
			excludedAssetId,
			otherAssetId
		]) {
			expect(await readPublicAssetBinary('default', blockedId), blockedId).toBeNull();
		}
		expect(await readPublicAssetBinary('docs-other', otherAssetId)).not.toBeNull();
		expect(await readPublicAssetBinary('docs-other', publicAssetId)).toBeNull();
		expect(await readPublicAssetBinary('missing-ws', publicAssetId)).toBeNull();
		expect(await readPublicAssetBinary('Default', publicAssetId)).toBeNull();

		const handler = getPublicAsset as unknown as (event: {
			params: { workspace: string; id: string };
		}) => Promise<Response>;
		const allowed = await handler({ params: { workspace: 'default', id: publicAssetId } });
		expect(allowed.status).toBe(200);
		expect(allowed.headers.get('content-type')).toBe('image/png');
		expect(allowed.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
		expect(allowed.headers.get('x-content-type-options')).toBe('nosniff');
		expect(allowed.headers.get('content-disposition')).toMatch(/^inline;/);
		expect(Buffer.from(await allowed.arrayBuffer())).toEqual(publicAssetBytes);

		const denied = await handler({
			params: { workspace: 'default', id: unreferencedAssetId }
		});
		expect(denied.status).toBe(404);
		expect(denied.headers.get('cache-control')).toBe('no-store');
		const wrongWorkspace = await handler({
			params: { workspace: 'docs-other', id: publicAssetId }
		});
		expect(wrongWorkspace.status).toBe(404);

		await getPool().query(
			`UPDATE workspaces SET docs_manifest = '[]'::jsonb WHERE slug = 'default'`
		);
		try {
			expect(await readPublicAssetBinary('default', publicAssetId)).toBeNull();
		} finally {
			await updateWorkspaceDocsManifest(
				'default',
				importedManifest as unknown as Record<string, unknown>
			);
		}
	});

	it('resolves public asset refs from rendered output and ignores non-rendered mentions/branding', async () => {
		const snippetPage = await loadPublicDocsPage('default', 'docs/asset-snippet');
		expect(snippetPage?.page?.html).toContain(`src="/w/default/_assets/${snippetAssetId}"`);
		expect(await readPublicAssetBinary('default', snippetAssetId)).not.toBeNull();

		for (const [path, assetId] of [
			['docs/asset-encoded-entity', encodedEntityAssetId],
			['docs/asset-encoded-percent', encodedPercentAssetId],
			['docs/asset-query', queryAssetId]
		] as const) {
			const rendered = await loadPublicDocsPage('default', path);
			expect(rendered?.page?.html, path).toContain(`/w/default/_assets/${assetId}`);
			expect(await readPublicAssetBinary('default', assetId), path).not.toBeNull();
		}
		const queryPage = await loadPublicDocsPage('default', 'docs/asset-query');
		expect(queryPage?.page?.html).toContain(
			`src="/w/default/_assets/${queryAssetId}?v=2#frag"`
		);

		for (const hiddenId of [
			codeMentionAssetId,
			commentMentionAssetId,
			proseMentionAssetId,
			inertAttrAssetId
		]) {
			expect(await readPublicAssetBinary('default', hiddenId), hiddenId).toBeNull();
		}

		try {
			const brandedManifest = {
				...importedManifest,
				branding: {
					...(importedManifest.branding ?? {}),
					name: 'Acme Docs',
					logo: `/_api/assets/${brandAssetId}`,
					favicon: `/_api/assets/${brandFaviconAssetId}`
				}
			};
			await updateWorkspaceDocsManifest(
				'default',
				brandedManifest as unknown as Record<string, unknown>
			);
			const shell = await getPublicDocsShell('default');
			expect(shell?.branding.logo).toBe(`/w/default/_assets/${brandAssetId}`);
			expect(shell?.branding.favicon).toBe(`/w/default/_assets/${brandFaviconAssetId}`);
			expect(await readPublicAssetBinary('default', brandAssetId)).not.toBeNull();
			expect(await readPublicAssetBinary('default', brandFaviconAssetId)).not.toBeNull();
		} finally {
			await updateWorkspaceDocsManifest(
				'default',
				importedManifest as unknown as Record<string, unknown>
			);
		}
	});

	it('caches rendered public asset references and invalidates on page/snippet/manifest changes', async () => {
		clearPublicAssetReferenceCaches();
		const originalSnippet = `![Snippet asset](/_api/assets/${snippetAssetId})`;
		const mentionsResult = await getPool().query<{ content: string }>(
			`SELECT content FROM pages WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = 'default') AND slug = 'docs/asset-mentions'`
		);
		const originalMentions = mentionsResult.rows[0]!.content;
		const renderSpy = vi.spyOn(markdownService, 'renderPublicMarkdownDocument');
		try {
			expect(await readPublicAssetBinary('default', cachePageAssetId)).toBeNull();
			const initialCalls = renderSpy.mock.calls.length;
			expect(initialCalls).toBeGreaterThan(0);
			expect(await readPublicAssetBinary('default', publicAssetId)).not.toBeNull();
			expect(await readPublicAssetBinary('default', cachePageAssetId)).toBeNull();
			expect(renderSpy.mock.calls.length).toBe(initialCalls);

			await getPool().query(
				`UPDATE pages SET content = $1 WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = 'default') AND slug = 'docs/asset-mentions'`,
				[`![Cache page](/_api/assets/${cachePageAssetId})`]
			);
			expect(await readPublicAssetBinary('default', cachePageAssetId)).not.toBeNull();
			expect(renderSpy.mock.calls.length).toBe(initialCalls + 1);

			await saveWorkspaceDocsSnippet(
				{
					name: 'asset-snippet',
					title: 'Asset snippet',
					content: `![Snippet cache](/_api/assets/${cacheSnippetAssetId})`
				},
				'default'
			);
			expect(await readPublicAssetBinary('default', cacheSnippetAssetId)).not.toBeNull();
			await saveWorkspaceDocsSnippet(
				{ name: 'asset-snippet', title: 'Asset snippet', content: originalSnippet },
				'default'
			);
			expect(await readPublicAssetBinary('default', cacheSnippetAssetId)).toBeNull();

			const brandedManifest = {
				...importedManifest,
				branding: {
					...(importedManifest.branding ?? {}),
					name: 'Acme Docs',
					logo: `/_api/assets/${cacheBrandAssetId}`
				}
			};
			await updateWorkspaceDocsManifest(
				'default',
				brandedManifest as unknown as Record<string, unknown>
			);
			expect(await readPublicAssetBinary('default', cacheBrandAssetId)).not.toBeNull();
			await updateWorkspaceDocsManifest(
				'default',
				importedManifest as unknown as Record<string, unknown>
			);
			expect(await readPublicAssetBinary('default', cacheBrandAssetId)).toBeNull();
		} finally {
			renderSpy.mockRestore();
			await getPool().query(
				`UPDATE pages SET content = $1 WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = 'default') AND slug = 'docs/asset-mentions'`,
				[originalMentions]
			);
			await saveWorkspaceDocsSnippet(
				{ name: 'asset-snippet', title: 'Asset snippet', content: originalSnippet },
				'default'
			);
			await updateWorkspaceDocsManifest(
				'default',
				importedManifest as unknown as Record<string, unknown>
			);
			clearPublicAssetReferenceCaches();
		}
	});

	it('fails closed on render errors, rate limits asset route, and rewrites absolute same-origin branding', async () => {
		clearPublicAssetReferenceCaches();
		const renderFailure = vi
			.spyOn(markdownService, 'renderPublicMarkdownDocument')
			.mockImplementation(() => {
				throw new Error('render failure');
			});
		const handler = getPublicAsset as unknown as (event: {
			params: { workspace: string; id: string };
			url?: URL;
			getClientAddress?: () => string;
		}) => Promise<Response>;
		try {
			expect(await readPublicAssetBinary('default', publicAssetId)).toBeNull();
			const failedRoute = await handler({
				params: { workspace: 'default', id: publicAssetId },
				url: new URL('https://docs.example/w/default/docs/assets'),
				getClientAddress: () => '198.51.100.8'
			});
			expect(failedRoute.status).toBe(404);
		} finally {
			renderFailure.mockRestore();
			clearPublicAssetReferenceCaches();
		}

		resetRouteRateLimitsForTests();
		try {
			const params = { workspace: 'default', id: publicAssetId };
			for (let index = 0; index < 60; index += 1) {
				const response = await handler({
					params,
					url: new URL('https://docs.example/w/default/docs/assets'),
					getClientAddress: () => '198.51.100.99'
				});
				expect(response.status).toBe(200);
				await response.arrayBuffer();
			}
			const limited = await handler({
				params,
				url: new URL('https://docs.example/w/default/docs/assets'),
				getClientAddress: () => '198.51.100.99'
			});
			expect(limited.status).toBe(429);
			expect(limited.headers.get('content-type')).toContain('text/plain');
			expect(limited.headers.get('content-disposition')).toBeNull();
			expect(limited.headers.get('cache-control')).toBe('no-store');
			expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
		} finally {
			resetRouteRateLimitsForTests();
		}

		const previousSiteUrl = process.env.PUBLIC_SITE_URL;
		const previousOrigin = process.env.ORIGIN;
		delete process.env.PUBLIC_SITE_URL;
		delete process.env.ORIGIN;
		try {
			const absoluteBranded = {
				...importedManifest,
				branding: {
					...(importedManifest.branding ?? {}),
					name: 'Acme Docs',
					logo: `https://docs.example/_api/assets/${brandAssetId}`,
					favicon: `https://docs.example/_api/assets/${brandFaviconAssetId}`
				}
			};
			await updateWorkspaceDocsManifest(
				'default',
				absoluteBranded as unknown as Record<string, unknown>
			);
			const shell = await getPublicDocsShell('default', 'https://docs.example');
			expect(shell?.branding.logo).toBe(`/w/default/_assets/${brandAssetId}`);
			expect(shell?.branding.favicon).toBe(`/w/default/_assets/${brandFaviconAssetId}`);
			expect(
				await readPublicAssetBinary('default', brandAssetId, {
					requestOrigin: 'https://docs.example'
				})
			).not.toBeNull();
			const loaded = await loadPublicDocsPage('default', 'docs/public-guide', {
				origin: 'https://docs.example'
			});
			expect(loaded?.page?.shell.branding.logo).toBe(`/w/default/_assets/${brandAssetId}`);
			expect(loaded?.page?.shell.branding.favicon).toBe(
				`/w/default/_assets/${brandFaviconAssetId}`
			);
		} finally {
			if (previousSiteUrl === undefined) delete process.env.PUBLIC_SITE_URL;
			else process.env.PUBLIC_SITE_URL = previousSiteUrl;
			if (previousOrigin === undefined) delete process.env.ORIGIN;
			else process.env.ORIGIN = previousOrigin;
			await updateWorkspaceDocsManifest(
				'default',
				importedManifest as unknown as Record<string, unknown>
			);
			clearPublicAssetReferenceCaches();
		}
	});

	it('filters excluded pages from llms/sitemap/raw endpoints and exposes manifest redirects', async () => {
		const llms = await buildLlmsTxt('default', 'https://docs.example');
		expect(llms).toContain('docs/public-guide.md');
		expect(llms).not.toContain('docs/excluded');
		expect(llms).not.toContain('internal/hidden-public');
		expect(llms).not.toContain('docs/private-only');
		expect(llms).not.toContain('docs/workspace-only');
		const searchResults = await searchPublicDocs('default', 'content');
		expect(searchResults.map((item) => item.path)).toContain('docs/public-guide');
		expect(searchResults.map((item) => item.path)).not.toContain('docs/excluded');
		expect(searchResults.map((item) => item.path)).not.toContain('internal/hidden-public');
		expect(searchResults.map((item) => item.path)).not.toContain('docs/private-only');
		expect(await searchPublicDocs('default', 'EXCLUDED_PAGE_CONTENT')).toEqual([]);
		expect(await searchPublicDocs('default', 'PRIVATE_ONLY_CONTENT')).toEqual([]);
		const full = await buildLlmsFullTxt('default', 'https://docs.example');
		expect(full).toContain('PUBLIC_GUIDE_CONTENT');
		expect(full).not.toContain('EXCLUDED_PAGE_CONTENT');
		expect(full).not.toContain('INTERNAL_HIDDEN_CONTENT');
		expect(full).not.toContain('PRIVATE_ONLY_CONTENT');
		expect(full).not.toContain('WORKSPACE_ONLY_CONTENT');

		const previousSiteUrl = process.env.PUBLIC_SITE_URL;
		process.env.PUBLIC_SITE_URL = 'https://docs.example';
		try {
			const xml = await buildSitemapXml();
			expect(xml).toContain('<loc>https://docs.example/w/default/docs/public-guide</loc>');
			expect(xml).toContain(`<loc>https://docs.example/w/${otherWorkspace}/docs/public-other</loc>`);
			expect(xml).not.toContain('docs/excluded');
			expect(xml).not.toContain('internal/hidden-public');
			expect(xml).not.toContain('docs/private-only');
			expect(xml).not.toContain('/_edit');
			expect(xml).not.toContain('/_mcp');

			const sitemapResponse = await (getSitemapXml as unknown as (event: { url: URL }) => Promise<Response>)({
				url: new URL('https://docs.example/sitemap.xml')
			});
			expect(sitemapResponse.status).toBe(200);
			expect(sitemapResponse.headers.get('content-type')).toContain('application/xml');
			expect(sitemapResponse.headers.get('cache-control')).toBe(PUBLIC_DOCS_CACHE_CONTROL);
			expect(await sitemapResponse.text()).toContain('https://docs.example/w/default/docs/public-guide');
		} finally {
			if (previousSiteUrl === undefined) delete process.env.PUBLIC_SITE_URL;
			else process.env.PUBLIC_SITE_URL = previousSiteUrl;
		}

		const previousRobotsUrl = process.env.PUBLIC_SITE_URL;
		process.env.PUBLIC_SITE_URL = 'https://docs.example';
		try {
			const robotsResponse = await (getRobots as unknown as (event: { url: URL }) => Promise<Response>)({
				url: new URL('https://evil-host.example/robots.txt')
			});
			expect(robotsResponse.status).toBe(200);
			const robots = await robotsResponse.text();
			expect(robots).toContain('Sitemap: https://docs.example/sitemap.xml');
			expect(robots).not.toMatch(/^Disallow: \/_api$/m);
			expect(robots).toContain('Allow: /_api/assets/');
			expect(robots).toContain('Allow: /_api/diagrams/');
			for (const blocked of ['/_edit', '/_reviews', '/_kanban', '/_notes', '/_rbac', '/_tokens', '/_mcp', '/_api/backup']) {
				expect(robots).toContain(`Disallow: ${blocked}`);
			}
			expect(robots).not.toContain('evil-host.example');
		} finally {
			if (previousRobotsUrl === undefined) delete process.env.PUBLIC_SITE_URL;
			else process.env.PUBLIC_SITE_URL = previousRobotsUrl;
		}

		const rawHandler = getRawMarkdown as unknown as (event: {
			params: Record<string, string>;
		}) => Promise<Response>;
		const rawPublic = await rawHandler({ params: { workspace: 'default', path: 'docs/public-guide' } });
		expect(rawPublic.status).toBe(200);
		expect(rawPublic.headers.get('content-type')).toContain('text/markdown');
		expect(await rawPublic.text()).toContain('PUBLIC_GUIDE_CONTENT');
		for (const blocked of [
			'docs/excluded',
			'internal/hidden-public',
			'docs/private-only',
			'docs/workspace-only',
			'docs/draft-only',
			'docs/missing',
			'docs/missing-old',
			'docs/old-to-private',
			'docs/old-to-excluded'
		]) {
			const response = await rawHandler({ params: { workspace: 'default', path: blocked } });
			expect(response.status).toBe(404);
		}
		const rawRedirect = await rawHandler({
			params: { workspace: 'default', path: 'docs/old-guide' }
		});
		expect(rawRedirect.status).toBe(308);
		expect(rawRedirect.headers.get('location')).toBe('/w/default/docs/public-guide.md');
	});

	it('manages reusable snippets and keeps OpenAPI endpoints in MCP list_api_endpoints', async () => {
		const snippets = await listWorkspaceDocsSnippets('default');
		expect(snippets.map((snippet) => snippet.name)).toContain('install');
		expect((await getWorkspaceDocsSnippetMap('default')).install).toContain('SNIPPET_INSTALL');

		await saveWorkspaceDocsSnippet(
			{ name: 'Second Snippet', title: 'Second', content: 'SECOND_SNIPPET_CONTENT' },
			'default'
		);
		expect((await listWorkspaceDocsSnippets('default')).some((snippet) => snippet.name === 'second-snippet')).toBe(
			true
		);
		await expect(
			saveWorkspaceDocsSnippet({ name: 'Invalid Name!', title: '', content: 'x' }, 'default')
		).rejects.toThrow();
		expect(await deleteWorkspaceDocsSnippet('second-snippet', 'default')).toEqual({
			deleted: true,
			name: 'second-snippet'
		});
		expect((await listWorkspaceDocsSnippets('default')).some((snippet) => snippet.name === 'second-snippet')).toBe(
			false
		);

		const user = await signupNativeUser({
			email: 'phase5-docs@local.kb',
			name: 'Phase 5 Docs',
			password: 'password123',
			role: 'admin',
			avatarColor: '#0ea5e9'
		});
		const token = await createMcpToken(
			{
				name: 'Phase 5 MCP',
				workspaceId: 'default',
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: user.user.id, name: user.user.name, role: 'admin' }
		);
		const auth = await authenticateMcpBearerToken(`Bearer ${token.plaintextToken}`);
		expect(auth.ok).toBe(true);
		if (!auth.ok) return;
		const response = await handleMcpRpcMessage(auth.context, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'list_api_endpoints', arguments: {} }
		});
		const endpoints = JSON.parse(
			(response?.result as { content: { text: string }[] }).content[0].text
		) as Array<{ method: string; path: string; auth: string }>;
		expect(endpoints.some((endpoint) => endpoint.path === '/sitemap.xml')).toBe(true);
		expect(endpoints.some((endpoint) => endpoint.method === 'GET' && endpoint.path === '/pets/{petId}')).toBe(true);
		expect(endpoints.some((endpoint) => endpoint.method === 'POST' && endpoint.path === '/pets/{petId}')).toBe(true);
		const petEndpoint = endpoints.find(
			(endpoint) => endpoint.method === 'GET' && endpoint.path === '/pets/{petId}'
		);
		expect(petEndpoint?.auth).toBe('bearer');
		expect(endpoints.some((endpoint) => endpoint.path === '/private-secret')).toBe(false);
		expect(await getPublicWorkspaceDocsManifest('default')).not.toBeNull();
		expect(await getPublicWorkspaceDocsManifest('missing-ws')).toBeNull();

		const restrictedRole = await insertRole({
			slug: 'docs-secret-denied',
			name: 'Docs Secret Denied',
			description: 'Denied secret subtree',
			permissions: ['pages:read', 'mcp:use'],
			pageRules: [
				{
					match: 'subtree',
					path: 'secret',
					effect: 'deny',
					permissions: ['pages:read']
				}
			],
			isSystem: false,
			workspaceSlug: 'default',
			now: new Date().toISOString()
		});
		const restrictedUser = await signupNativeUser({
			email: 'phase5-restricted@local.kb',
			name: 'Phase 5 Restricted',
			password: 'password123',
			role: 'viewer',
			avatarColor: '#10b981'
		});
		await getPool().query(
			`UPDATE workspace_members SET role_id = $1
			 WHERE user_id = $2 AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`,
			[restrictedRole.id, restrictedUser.user.id]
		);
		const restrictedToken = await createMcpToken(
			{
				name: 'Phase 5 Restricted MCP',
				workspaceId: 'default',
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: restrictedUser.user.id, name: restrictedUser.user.name, role: 'viewer' }
		);
		const restrictedAuth = await authenticateMcpBearerToken(
			`Bearer ${restrictedToken.plaintextToken}`
		);
		expect(restrictedAuth.ok).toBe(true);
		if (!restrictedAuth.ok) return;
		const treeResponse = await handleMcpRpcMessage(restrictedAuth.context, {
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: { name: 'list_nav_tree', arguments: {} }
		});
		const treeText = (treeResponse?.result as { content: { text: string }[] }).content[0].text;
		expect(treeText).not.toContain('Secret Folder');
		expect(treeText).not.toContain('secret-icon');
		expect(treeText).not.toContain('"path":"secret');
		expect(treeText).toContain('docs/public-guide');

		const parentRole = await insertRole({
			slug: 'docs-folder-parent',
			name: 'Docs Folder Parent',
			description: 'Denied folder but allowed child',
			permissions: ['pages:read', 'mcp:use'],
			pageRules: [
				{
					match: 'subtree',
					path: 'secret',
					effect: 'deny',
					permissions: ['pages:read']
				},
				{
					match: 'exact',
					path: 'secret/allowed',
					effect: 'allow',
					permissions: ['pages:read']
				}
			],
			isSystem: false,
			workspaceSlug: 'default',
			now: new Date().toISOString()
		});
		const parentUser = await signupNativeUser({
			email: 'phase5-parent@local.kb',
			name: 'Phase 5 Parent',
			password: 'password123',
			role: 'viewer',
			avatarColor: '#f59e0b'
		});
		await getPool().query(
			`UPDATE workspace_members SET role_id = $1
			 WHERE user_id = $2 AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`,
			[parentRole.id, parentUser.user.id]
		);
		const parentToken = await createMcpToken(
			{
				name: 'Phase 5 Parent MCP',
				workspaceId: 'default',
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: parentUser.user.id, name: parentUser.user.name, role: 'viewer' }
		);
		const parentAuth = await authenticateMcpBearerToken(`Bearer ${parentToken.plaintextToken}`);
		expect(parentAuth.ok).toBe(true);
		if (parentAuth.ok) {
			const parentTree = await handleMcpRpcMessage(parentAuth.context, {
				jsonrpc: '2.0',
				id: 21,
				method: 'tools/call',
				params: { name: 'list_nav_tree', arguments: {} }
			});
			const parentTreeText = (parentTree?.result as { content: { text: string }[] }).content[0]
				.text;
			expect(parentTreeText).toContain('secret/allowed');
			expect(parentTreeText).not.toContain('secret/hidden');
		}

		const readOnlyMcpToken = await createMcpToken(
			{
				name: 'MCP read only without pages',
				workspaceId: 'default',
				scopes: ['mcp:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: user.user.id, name: user.user.name, role: 'admin' }
		);
		const readOnlyAuth = await authenticateMcpBearerToken(
			`Bearer ${readOnlyMcpToken.plaintextToken}`
		);
		expect(readOnlyAuth.ok).toBe(true);
		if (readOnlyAuth.ok) {
			const list = await handleMcpRpcMessage(readOnlyAuth.context, {
				jsonrpc: '2.0',
				id: 3,
				method: 'tools/list'
			});
			const names = ((list?.result as { tools: { name: string }[] })?.tools ?? []).map(
				(tool) => tool.name
			);
			expect(names).not.toContain('list_api_endpoints');
		}
	});

	it('H-2/M-1: fails closed on invalid stored manifest and never serializes raw manifest/workspace metadata', async () => {
		expect(await getPublicDocsShell('docs-empty')).toBeNull();
		await expect(
			loadHomeDocsPage({
				params: { workspace: 'docs-empty' },
				url: new URL('https://docs.example/w/docs-empty'),
				locals: { user: null },
				setHeaders: () => undefined
			} as never)
		).rejects.toMatchObject({ status: 404 });

		await updateWorkspaceDocsManifest('default', {
			branding: { colors: { primary: 'not-a-color' } }
		});
		expect(await getPublicDocsShell('default')).toBeNull();
		expect(await getPublicPages('default')).toEqual([]);
		expect(await getPublicPageMarkdown('docs/public-guide', 'default')).toBeNull();
		expect(await loadPublicDocsPage('default', 'docs/public-guide')).toBeNull();
		expect(await findPublicDocsRedirect('docs/old-guide', 'default')).toBeNull();
		expect(await buildLlmsTxt('default', 'https://docs.example')).not.toContain('Public Guide');
		expect(await buildLlmsFullTxt('default', 'https://docs.example')).not.toContain(
			'PUBLIC_GUIDE_CONTENT'
		);
		expect(await buildSitemapXml('https://docs.example')).not.toContain('/w/default/');
		await updateWorkspaceDocsManifest(
			'default',
			importedManifest as unknown as Record<string, unknown>
		);
		expect(await getPublicDocsShell('default')).not.toBeNull();

		for (const rawValue of ['[]', 'null', '"string-manifest"', '123', 'true']) {
			await getPool().query(
				`UPDATE workspaces SET docs_manifest = $1::jsonb WHERE slug = 'default'`,
				[rawValue]
			);
			expect(await getPublicDocsShell('default'), rawValue).toBeNull();
			expect(await getPublicPages('default'), rawValue).toEqual([]);
			expect(await getPublicPageMarkdown('docs/public-guide', 'default'), rawValue).toBeNull();
			expect(await loadPublicDocsPage('default', 'docs/public-guide'), rawValue).toBeNull();
			expect(await getPublicWorkspaceDocsManifest('default'), rawValue).toBeNull();
			expect(await buildSitemapXml('https://docs.example'), rawValue).not.toContain('/w/default/');
		}
		await updateWorkspaceDocsManifest(
			'default',
			importedManifest as unknown as Record<string, unknown>
		);
		expect(await getPublicDocsShell('default')).not.toBeNull();
	});

	it('M-4: prefers configured PUBLIC_SITE_URL over spoofed Host/request origin in callers and metadata', async () => {
		const previous = process.env.PUBLIC_SITE_URL;
		process.env.PUBLIC_SITE_URL = 'https://docs.example';
		try {
			const evil = 'https://evil-host.example';
			expect(getPublicSiteOrigin(evil)).toBe('https://docs.example');
			const llmsResponse = await (getLlmsTxt as unknown as (event: { url: URL }) => Promise<Response>)({
				url: new URL(`${evil}/llms.txt`)
			});
			const llmsBody = await llmsResponse.text();
			expect(llmsBody).toContain('https://docs.example/w/default/docs/public-guide.md');
			expect(llmsBody).not.toContain('evil-host.example');
			const fullResponse = await (getLlmsFullTxt as unknown as (event: { url: URL }) => Promise<Response>)({
				url: new URL(`${evil}/llms-full.txt?workspace=default`)
			});
			expect(await fullResponse.text()).not.toContain('evil-host.example');
			const skillResponse = await (getSkillMd as unknown as (event: { url: URL }) => Promise<Response>)({
				url: new URL(`${evil}/skill.md`)
			});
			const skillBody = await skillResponse.text();
			expect(skillBody).toContain('https://docs.example/llms.txt');
			expect(skillBody).not.toContain('evil-host.example');
			const sitemapResponse = await (getSitemapXml as unknown as (event: { url: URL }) => Promise<Response>)({
				url: new URL(`${evil}/sitemap.xml`)
			});
			const sitemapBody = await sitemapResponse.text();
			expect(sitemapBody).toContain('https://docs.example/w/default/docs/public-guide');
			expect(sitemapBody).not.toContain('evil-host.example');
			const page = await loadPublicDocsPage('default', 'docs/public-guide', {
				origin: evil
			});
			expect(page?.page?.meta.canonicalUrl).toBe(
				'https://docs.example/w/default/docs/public-guide'
			);
			expect(page?.page?.meta.ogUrl).toBe('https://docs.example/w/default/docs/public-guide');
		} finally {
			if (previous === undefined) delete process.env.PUBLIC_SITE_URL;
			else process.env.PUBLIC_SITE_URL = previous;
		}
	});

	it('H-1 endpoint: env-only allowlist, payload size limit, and per-workspace/IP rate limit', async () => {
		const previousAllowlist = process.env.OPENAPI_ALLOWED_BASE_URLS;
		resetOpenApiTryRateLimits();
		try {
			delete process.env.OPENAPI_ALLOWED_BASE_URLS;
			const handler = postTryOpenApi as unknown as (event: {
				request: Request;
				getClientAddress: () => string;
			}) => Promise<Response>;
			const blocked = await handler({
				request: new Request('https://docs.example/_api/openapi/try', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						workspace: 'default',
						targetUrl: 'https://api.example.com/v1/pets'
					})
				}),
				getClientAddress: () => '9.9.9.1'
			});
			expect(blocked.status).toBe(403);

			const emptyWorkspace = await handler({
				request: new Request('https://docs.example/_api/openapi/try', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						workspace: 'docs-empty',
						targetUrl: 'https://api.example.com/v1/pets'
					})
				}),
				getClientAddress: () => '9.9.9.5'
			});
			const missingWorkspace = await handler({
				request: new Request('https://docs.example/_api/openapi/try', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						workspace: 'missing-workspace',
						targetUrl: 'https://api.example.com/v1/pets'
					})
				}),
				getClientAddress: () => '9.9.9.6'
			});
			expect(emptyWorkspace.status).toBe(404);
			expect(missingWorkspace.status).toBe(404);
			const missingText = await missingWorkspace.text();
			expect(await emptyWorkspace.text()).toBe(missingText);

			await getPool().query(
				`UPDATE workspaces SET docs_manifest = '[]'::jsonb WHERE slug = 'default'`
			);
			try {
				const invalidManifest = await handler({
					request: new Request('https://docs.example/_api/openapi/try', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							workspace: 'default',
							targetUrl: 'https://api.example.com/v1/pets'
						})
					}),
					getClientAddress: () => '9.9.9.8'
				});
				expect(invalidManifest.status).toBe(404);
				expect(await invalidManifest.text()).toBe(missingText);
			} finally {
				await updateWorkspaceDocsManifest(
					'default',
					importedManifest as unknown as Record<string, unknown>
				);
			}

			process.env.OPENAPI_ALLOWED_BASE_URLS = 'https://api.example.com/v1';
			const successSpy = vi
				.spyOn(openapiTryService, 'tryOpenApiRequest')
				.mockResolvedValue({
					status: 200,
					contentType: 'application/json',
					body: '{"ok":true}',
					truncated: false
				});
			try {
				const success = await handler({
					request: new Request('https://docs.example/_api/openapi/try', {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							'x-forwarded-for': '203.0.113.5, 10.0.0.1'
						},
						body: JSON.stringify({
							workspace: 'default',
							targetUrl: 'https://api.example.com/v1/pets',
							method: 'POST',
							headers: { 'x-test': '1' },
							body: 'hello'
						})
					}),
					getClientAddress: () => {
						throw new Error('address unavailable');
					}
				});
				expect(success.status).toBe(200);
				expect(success.headers.get('cache-control')).toBe('no-store');
				expect(success.headers.get('x-content-type-options')).toBe('nosniff');
				expect(await success.json()).toEqual({
					status: 200,
					contentType: 'application/json',
					body: '{"ok":true}',
					truncated: false
				});
				expect(successSpy).toHaveBeenCalledWith(
					{
						targetUrl: 'https://api.example.com/v1/pets',
						method: 'POST',
						headers: { 'x-test': '1' },
						body: 'hello'
					},
					expect.objectContaining({
						allowedBaseUrls: ['https://api.example.com/v1'],
						rateLimitKey: 'default:shared'
					})
				);
			} finally {
				successSpy.mockRestore();
			}

			const coarseIp = '9.9.9.9';
			for (let index = 0; index < 60; index++) {
				const coarseAccepted = await handler({
					request: new Request('https://docs.example/_api/openapi/try', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: 'not-json'
					}),
					getClientAddress: () => coarseIp
				});
				expect(coarseAccepted.status).toBe(400);
			}
			const coarseLimited = await handler({
				request: new Request('https://docs.example/_api/openapi/try', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: 'not-json'
				}),
				getClientAddress: () => coarseIp
			});
			expect(coarseLimited.status).toBe(429);
			expect(coarseLimited.headers.get('retry-after')).toBe('60');

			const oversized = await handler({
				request: new Request('https://docs.example/_api/openapi/try', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ padding: 'x'.repeat(310 * 1024) })
				}),
				getClientAddress: () => '9.9.9.2'
			});
			expect(oversized.status).toBe(413);

			for (let index = 0; index < 20; index++) {
				const response = await handler({
					request: new Request('https://docs.example/_api/openapi/try', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							workspace: 'default',
							targetUrl: 'https://evil.example/v1/pets'
						})
					}),
					getClientAddress: () => '9.9.9.3'
				});
				expect(response.status).toBe(400);
			}
			const limited = await handler({
				request: new Request('https://docs.example/_api/openapi/try', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						workspace: 'default',
						targetUrl: 'https://evil.example/v1/pets'
					})
				}),
				getClientAddress: () => '9.9.9.3'
			});
			expect(limited.status).toBe(429);
			expect(limited.headers.get('retry-after')).toBe('60');
		} finally {
			resetOpenApiTryRateLimits();
			if (previousAllowlist === undefined) delete process.env.OPENAPI_ALLOWED_BASE_URLS;
			else process.env.OPENAPI_ALLOWED_BASE_URLS = previousAllowlist;
		}
	});
});
