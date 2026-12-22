import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { insertWorkspace } from '../repositories/workspace.repo.js';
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
	isPrivateOrReservedAddress,
	isUrlAllowedByBase,
	parseAndRenderOpenApiDocument,
	parseOpenApiDocument,
	renderOpenApiDocumentHtml,
	validateOpenApiTryItOutTarget
} from './openapi.service.js';
import { tryOpenApiRequest } from './openapi-try.service.js';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	buildLlmsFullTxt,
	buildLlmsTxt,
	buildSitemapXml,
	findPublicDocsRedirect,
	getPublicDocsShell,
	getPublicPageMarkdown,
	getPublicPages,
	loadPublicDocsPage,
	searchPublicDocs
} from './public-docs.service.js';
import { GET as getSitemapXml } from '../../../routes/sitemap.xml/+server.js';
import { GET as getRawMarkdown } from '../../../routes/w/[workspace]/[...path].md/+server.js';
import { load as loadDocsPage } from '../../../routes/w/[workspace]/[...path]/+page.server.js';

loadTestEnv();

const SAMPLE_YAML = `openapi: 3.0.3
info:
  title: Petstore API
  version: 1.2.3
  description: Sample API for docs rendering
servers:
  - url: https://api.example.com/v1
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
			},
			unknownFieldShouldBeStripped: true
		});
		expect(parsed.name).toBe('Docs Site');
		expect((parsed as Record<string, unknown>).unknownFieldShouldBeStripped).toBeUndefined();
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
			{ openapi: { sources: { bad: { title: 'Missing content' } } } }
		];
		for (const invalid of invalidCases) {
			expect(parseDocsManifest(invalid).success).toBe(false);
		}
		expect(normalizeStoredDocsManifest({ branding: { colors: { primary: 'bad' } } })).toEqual({});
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
});

describe.skipIf(!hasTestDatabaseUrl())('Phase 5 public docs integration (PostgreSQL)', () => {
	const otherWorkspace = 'docs-other';
	let importedManifest: ReturnType<typeof requireDocsManifest>;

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
		const now = new Date().toISOString();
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
					}
				],
				groups: [{ title: 'Reference', pages: [{ path: 'docs/api', title: 'API Reference' }] }]
			},
			versions: [
				{ id: 'v1', label: 'v1', default: true },
				{ id: 'v2', label: 'v2' }
			],
			redirects: { 'docs/old-guide': 'docs/public-guide' },
			exclude: ['docs/excluded', 'internal/*'],
			openapi: {
				sources: { petstore: { content: SAMPLE_YAML } },
				tryItOut: true,
				allowedBaseUrls: ['https://api.example.com/v1']
			}
		});
		await saveWorkspaceDocsSnippet(
			{ name: 'install', title: 'Install snippet', content: 'SNIPPET_INSTALL **content**' },
			'default'
		);
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('imports/exports validated docs manifests with permission-scoped service and rejects invalid input', async () => {
		const saved = await importWorkspaceDocsManifest('default', importedManifest);
		expect(saved.branding?.name).toBe('Acme Docs');
		expect((await exportWorkspaceDocsManifest('default')).name).toBe('Acme Docs');
		expect((await getWorkspaceDocsManifest('default')).branding?.colors?.primary).toBe('#0ea5e9');
		const exported = await exportWorkspaceDocsManifest('default');
		expect(exported.navigation?.tabs?.[0]?.tab).toBe('Guides');
		expect(exported.versions).toHaveLength(2);

		await expect(
			importWorkspaceDocsManifest('default', {
				branding: { colors: { primary: 'red' } },
				redirects: [{ from: 'old', to: 'https://evil.example' }]
			})
		).rejects.toThrow(/Invalid docs.json manifest/);
		expect((await exportWorkspaceDocsManifest('default')).branding?.colors?.primary).toBe('#0ea5e9');

		await expect(
			importWorkspaceDocsManifest('does-not-exist', { name: 'Nope' })
		).rejects.toThrow(/not found/i);
	});

	it('applies manifest navigation, versions, redirects, excludes, theming, snippets, OpenAPI, and SEO', async () => {
		const shell = await getPublicDocsShell('default', 'https://docs.example');
		expect(shell).not.toBeNull();
		expect(shell!.branding.name).toBe('Acme Docs');
		expect(shell!.branding.colors.primary).toBe('#0ea5e9');
		expect(shell!.branding.logo).toBe('/logo.svg');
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

		const snippetPage = await loadPublicDocsPage('default', 'docs/snippet-page');
		expect(snippetPage?.page?.html).toContain('SNIPPET_INSTALL');
		expect(snippetPage?.page?.html).toContain('<strong>content</strong>');
		expect(snippetPage?.page?.html).toContain('Missing snippet');

		const versioned = await loadPublicDocsPage('default', 'docs/public-guide', { version: 'v2' });
		expect(versioned?.page?.currentVersionId).toBe('v2');
		expect(versioned?.page?.versions.map((version) => version.id)).toEqual(['v1', 'v2']);
		const defaultVersion = await loadPublicDocsPage('default', 'docs/public-guide');
		expect(defaultVersion?.page?.currentVersionId).toBe('v1');

		const redirectResult = await loadPublicDocsPage('default', 'docs/old-guide');
		expect(redirectResult).toEqual({ redirectTo: '/w/default/docs/public-guide' });
		for (const blockedPath of [
			'docs/excluded',
			'internal/hidden-public',
			'docs/private-only',
			'docs/workspace-only',
			'docs/draft-only',
			'docs/missing'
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

		// Route loader applies cache headers and redirects / returns page data.
		const headers: Record<string, string> = {};
		const loaded = await loadDocsPage({
			params: { workspace: 'default', path: 'docs/public-guide' },
			url: new URL('https://docs.example/w/default/docs/public-guide'),
			setHeaders: (value: Record<string, string>) => Object.assign(headers, value)
		} as never);
		expect((loaded as { pageData?: { title?: string } }).pageData?.title).toBe('Public Guide');
		expect(headers['Cache-Control']).toMatch(/public/);
		await expect(
			loadDocsPage({
				params: { workspace: 'default', path: 'docs/old-guide' },
				url: new URL('https://docs.example/w/default/docs/old-guide'),
				setHeaders: () => undefined
			} as never)
		).rejects.toMatchObject({ status: 308, location: '/w/default/docs/public-guide' });
		await expect(
			loadDocsPage({
				params: { workspace: 'default', path: 'docs/private-only' },
				url: new URL('https://docs.example/w/default/docs/private-only'),
				setHeaders: () => undefined
			} as never)
		).rejects.toMatchObject({ status: 404 });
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

		const robots = await readFile(path.resolve('static/robots.txt'), 'utf8');
		expect(robots).toContain('Sitemap: /sitemap.xml');
		for (const blocked of ['/_edit', '/_reviews', '/_kanban', '/_notes', '/_rbac', '/_tokens', '/_api', '/_mcp']) {
			expect(robots).toContain(`Disallow: ${blocked}`);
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
			'docs/missing'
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
		) as Array<{ method: string; path: string }>;
		expect(endpoints.some((endpoint) => endpoint.path === '/sitemap.xml')).toBe(true);
		expect(endpoints.some((endpoint) => endpoint.method === 'GET' && endpoint.path === '/pets/{petId}')).toBe(true);
		expect(endpoints.some((endpoint) => endpoint.method === 'POST' && endpoint.path === '/pets/{petId}')).toBe(true);
		expect(await getPublicWorkspaceDocsManifest('default')).not.toBeNull();
		expect(await getPublicWorkspaceDocsManifest('missing-ws')).toBeNull();
	});
});
