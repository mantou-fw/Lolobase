import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../../hooks.server.js';
import { POST as copyMarkdownPost } from '../../../routes/w/[workspace]/_api/copy-markdown/+server.js';
import { load as loadDocsPage } from '../../../routes/w/[workspace]/[...path]/+page.server.js';
import {
	parseAcceptHeader,
	prefersMarkdownOverHtml
} from '../../domain/docs/accept-negotiation.js';
import {
	parseDocsManifest,
	resolveManifestContextual,
	requireDocsManifest
} from '../../domain/docs/docs-manifest.js';
import {
	PUBLIC_ACTION_HTTP_SCHEMES,
	PUBLIC_ACTION_IDE_SCHEMES,
	buildPublicPageActionLinks,
	isSafePublicActionUrl
} from '../../domain/docs/public-page-actions.js';
import { resetCacheStoreForTests } from '../cache/cache-store.js';
import { getPool, withTx } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { insertPage } from '../repositories/page.repo.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import { insertWorkspace, updateWorkspaceDocsManifest } from '../repositories/workspace.repo.js';
import { AUTH_COOKIE_NAME } from '../security/auth-guard.js';
import {
	hashClientAddress,
	resetRouteRateLimitsForTests
} from '../security/route-limits.js';
import { resolvePublicCopyMarkdownLimits } from '../config/public-copy-markdown-config.js';
import { validateDocsSet } from './docs-validation.service.js';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
	buildPublicDocsLinkHeader,
	getPublicDocsMarkdownNegotiationHeaders
} from './public-docs.service.js';

loadTestEnv();

const ORG_B_ID = '00000000-0000-4000-8000-0000000000b2';
const OTHER_WORKSPACE = 't19-other-workspace';
const ORG_B_WORKSPACE = 't19-org-b-docs';

const basePage = {
	workspaceId: 'default',
	description: '',
	icon: '',
	tags: [] as string[],
	publishState: 'published' as const,
	outboundTargets: [] as string[],
	visibility: 'public' as const,
	now: new Date().toISOString()
};

const CANARY = {
	public: 'T19_PUBLIC_CONTENT',
	draft: 'T19_DRAFT_CANARY',
	private: 'T19_PRIVATE_CANARY',
	excluded: 'T19_EXCLUDED_CANARY',
	otherWorkspace: 'T19_OTHER_WORKSPACE_CANARY',
	orgB: 'T19_ORG_B_CANARY'
};

let authToken = '';

interface HandleOptions {
	accept?: string;
	token?: string;
	ifNoneMatch?: string;
}

async function invokeHandle(
	pathname: string,
	options: HandleOptions = {}
): Promise<{ response: Response; resolved: boolean }> {
	const url = new URL(pathname, 'http://localhost:3000');
	const headers: Record<string, string> = {};
	if (options.accept !== undefined) headers.accept = options.accept;
	if (options.ifNoneMatch) headers['if-none-match'] = options.ifNoneMatch;
	const request = new Request(url, { headers });
	let resolved = false;
	const event = {
		url,
		request,
		params: {},
		cookies: {
			get: (name: string) =>
				options.token && name === AUTH_COOKIE_NAME ? options.token : undefined
		},
		locals: { user: null, role: null, workspaceSlug: null },
		getClientAddress: () => '203.0.113.9'
	};
	const response = await handle({
		event: event as never,
		resolve: async () => {
			resolved = true;
			return new Response('<html>HTML_FALLBACK</html>', {
				headers: { 'content-type': 'text/html; charset=utf-8' }
			});
		}
	} as never);
	return { response, resolved };
}

async function invokeCopyMarkdown(
	options: {
		workspace?: string;
		body?: unknown;
		rawBody?: string;
		client?: string;
		headers?: Record<string, string>;
	} = {}
): Promise<Response> {
	const workspace = options.workspace ?? 'default';
	const url = new URL(`https://docs.example/w/${workspace}/_api/copy-markdown`);
	const headers: Record<string, string> = {
		'content-type': 'application/json',
		...(options.headers ?? {})
	};
	const request = new Request(url, {
		method: 'POST',
		headers,
		body: options.rawBody ?? JSON.stringify(options.body ?? {})
	});
	return copyMarkdownPost({
		request,
		url,
		params: { workspace },
		locals: { user: null, role: null, workspaceSlug: null },
		getClientAddress: () => options.client ?? '203.0.113.10'
	} as never);
}

async function countCopyEvents(): Promise<{ docs: number; events: number }> {
	const result = await getPool().query<{ docs: number; events: number }>(
		`SELECT
			(SELECT count(*)::int FROM docs_events WHERE event_type = 'copy_markdown') AS docs,
			(SELECT count(*)::int FROM events WHERE type = 'copy_markdown') AS events`
	);
	return result.rows[0] ?? { docs: 0, events: 0 };
}

describe('T-19 domain: Accept negotiation, contextual manifest, action links', () => {
	it('parses Accept q-values with parameters and case-insensitivity', () => {
		const ranges = parseAcceptHeader(
			'Text/Markdown ; charset=UTF-8 ; Q=0.8, text/html;level=1;q=0.2, */*;q=0'
		);
		expect(ranges).toEqual([
			{ type: 'text', subtype: 'markdown', q: 0.8 },
			{ type: 'text', subtype: 'html', q: 0.2 },
			{ type: '*', subtype: '*', q: 0 }
		]);
		expect(parseAcceptHeader('')).toEqual([]);
		expect(parseAcceptHeader(null)).toEqual([]);
		expect(parseAcceptHeader('not a media type, text/plain;q=1')[0]).toEqual({
			type: 'text',
			subtype: 'plain',
			q: 1
		});
	});

	it('serves Markdown only for an explicit, strictly higher text/markdown preference', () => {
		const markdown = [
			'text/markdown',
			'text/markdown;q=0.9, text/html;q=0.8',
			'text/markdown;q=1, text/html;q=0.999',
			'text/markdown;q=0.5, */*;q=0.4',
			'text/markdown;q=0.5, text/*;q=0.4',
			'text/markdown;q=0.9, text/html;q=0',
			'TEXT/MARKDOWN; Q=0.9, TEXT/HTML; Q=0.1',
			'text/markdown; charset=utf-8; q=0.8, text/html; charset=utf-8; q=0.7'
		];
		for (const header of markdown) {
			expect(prefersMarkdownOverHtml(header), header).toBe(true);
		}

		const html = [
			'',
			'*/*',
			'text/*',
			'text/html',
			'text/html, text/markdown',
			'text/markdown, text/html',
			'text/markdown;q=0.8, text/html;q=0.8',
			'text/markdown;q=0.7, text/html;q=0.8',
			'text/markdown;q=0.8, */*;q=0.8',
			'text/markdown;q=0.8, */*;q=0.9',
			'text/markdown;q=0',
			'text/markdown;q=0.000',
			'text/markdown;q=bogus',
			'application/json',
			'text/html;q=1, text/markdown;q=0.999'
		];
		for (const header of html) {
			expect(prefersMarkdownOverHtml(header), header).toBe(false);
		}
	});

	it('keeps docs.json backward compatible with an optional strict contextual block', () => {
		expect(parseDocsManifest({}).success).toBe(true);
		expect(parseDocsManifest({ contextual: {} }).success).toBe(true);
		expect(parseDocsManifest({ contextual: { enabled: false } }).success).toBe(true);
		expect(
			parseDocsManifest({
				contextual: { enabled: true, actions: { copyPage: false, openIn: true } }
			}).success
		).toBe(true);
		for (const invalid of [
			{ contextual: { enabled: 'yes' } },
			{ contextual: { actions: { copyPage: 'no' } } },
			{ contextual: { unknownOption: true } },
			{ contextual: { actions: { unknownAction: true } } }
		]) {
			expect(parseDocsManifest(invalid).success, JSON.stringify(invalid)).toBe(false);
		}

		const defaults = resolveManifestContextual(undefined);
		expect(defaults).toEqual({
			enabled: true,
			actions: {
				copyPage: true,
				viewMarkdown: true,
				openIn: true,
				copyMcpUrl: true,
				ide: true
			}
		});
		const configured = resolveManifestContextual(
			requireDocsManifest({
				contextual: { enabled: false, actions: { copyPage: false, ide: false } }
			})
		);
		expect(configured.enabled).toBe(false);
		expect(configured.actions).toEqual({
			copyPage: false,
			viewMarkdown: true,
			openIn: true,
			copyMcpUrl: true,
			ide: false
		});
	});

	it('validates contextual docs.json through the docs validation pipeline', () => {
		const valid = validateDocsSet(
			[
				{
					path: 'docs.json',
					content: JSON.stringify({
						contextual: { enabled: true, actions: { copyPage: false } }
					})
				},
				{ path: 'home.md', content: '# Home' }
			],
			{ docsRoot: '' }
		);
		expect(valid.errorCount).toBe(0);
		expect(valid.ok).toBe(true);

		const invalid = validateDocsSet([
			{ path: 'docs.json', content: JSON.stringify({ contextual: { enabled: 'nope' } }) }
		]);
		expect(invalid.ok).toBe(false);
		expect(invalid.issues.some((item) => item.code === 'invalid_manifest')).toBe(true);
	});

	it('builds safe ChatGPT/Claude/Perplexity/Cursor/VS Code/Markdown/MCP links', () => {
		const links = buildPublicPageActionLinks({
			workspaceSlug: 'default',
			pagePath: 'docs/public',
			pageUrl: 'https://docs.example/w/default/docs/public'
		});
		const prompt = encodeURIComponent('Read https://docs.example/w/default/docs/public');
		expect(links.markdownUrl).toBe('/w/default/docs/public.md');
		expect(links.mcpPath).toBe('/w/default/mcp');
		expect(links.mcpUrl).toBe('https://docs.example/w/default/mcp');
		expect(links.chatgptUrl).toBe(`https://chatgpt.com/?q=${prompt}`);
		expect(links.claudeUrl).toBe(`https://claude.ai/new?q=${prompt}`);
		expect(links.perplexityUrl).toBe(`https://www.perplexity.ai/search?q=${prompt}`);

		for (const url of [links.chatgptUrl, links.claudeUrl, links.perplexityUrl]) {
			expect(isSafePublicActionUrl(url, PUBLIC_ACTION_HTTP_SCHEMES)).toBe(true);
		}
		for (const url of [links.cursorUrl, links.vscodeUrl]) {
			expect(isSafePublicActionUrl(url, PUBLIC_ACTION_IDE_SCHEMES)).toBe(true);
			expect(url).not.toMatch(/^(?:javascript|data|vbscript):/i);
		}
		const cursor = new URL(links.cursorUrl);
		expect(cursor.protocol).toBe('cursor:');
		expect(cursor.searchParams.get('name')).toBe('Lolobase Docs');
		expect(
			JSON.parse(Buffer.from(cursor.searchParams.get('config') ?? '', 'base64').toString('utf8'))
		).toEqual({ url: 'https://docs.example/w/default/mcp' });
		expect(JSON.parse(decodeURIComponent(links.vscodeUrl.split('?')[1] ?? ''))).toEqual({
			name: 'Lolobase Docs',
			type: 'http',
			url: 'https://docs.example/w/default/mcp'
		});
	});

	it('drops unsafe origins and percent-encodes every path segment', () => {
		const unsafe = buildPublicPageActionLinks({
			workspaceSlug: 'default',
			pagePath: 'docs/public',
			pageUrl: 'javascript:alert(1)',
			siteOrigin: 'javascript:alert(2)'
		});
		for (const url of [
			unsafe.chatgptUrl,
			unsafe.claudeUrl,
			unsafe.perplexityUrl,
			unsafe.cursorUrl,
			unsafe.vscodeUrl
		]) {
			expect(url).not.toMatch(/javascript/i);
		}
		expect(unsafe.mcpUrl).toBe('/w/default/mcp');

		const encoded = buildPublicPageActionLinks({
			workspaceSlug: 'default',
			pagePath: 'docs/a b&c',
			pageUrl: 'https://docs.example/w/default/docs/a'
		});
		expect(encoded.markdownUrl).toBe('/w/default/docs/a%20b%26c.md');

		expect(isSafePublicActionUrl('javascript:alert(1)', PUBLIC_ACTION_HTTP_SCHEMES)).toBe(false);
		expect(isSafePublicActionUrl('data:text/html,<b>x</b>', PUBLIC_ACTION_HTTP_SCHEMES)).toBe(
			false
		);
		expect(isSafePublicActionUrl('//evil.example', PUBLIC_ACTION_HTTP_SCHEMES)).toBe(false);
		expect(isSafePublicActionUrl('https://example.com', PUBLIC_ACTION_HTTP_SCHEMES)).toBe(true);
		expect(
			isSafePublicActionUrl('https://user:pass@example.com', PUBLIC_ACTION_HTTP_SCHEMES)
		).toBe(false);
		expect(isSafePublicActionUrl('https://example.com/\npath', PUBLIC_ACTION_HTTP_SCHEMES)).toBe(
			false
		);
		expect(
			isSafePublicActionUrl('cursor://anysphere.cursor-deeplink/mcp/install?x=1', PUBLIC_ACTION_IDE_SCHEMES)
		).toBe(true);
	});

	it('builds the exact E4.6 Link header and encodes hostile path content', () => {
		expect(buildPublicDocsLinkHeader('default', 'docs/public-guide')).toBe(
			'</llms.txt>; rel="llms", </w/default/docs/public-guide.md>; rel="alternate"; type="text/markdown", </w/default/mcp>; rel="mcp"'
		);
		const injected = buildPublicDocsLinkHeader('team one', 'docs/a&b\nc');
		expect(injected).toContain('</w/team%20one/docs/a%26b%0Ac.md>');
		expect(injected.split('\n')).toHaveLength(1);
	});

	it('emits Vary: Accept, Cookie for Markdown with auth/anon cache policies', () => {
		const anonymous = getPublicDocsMarkdownNegotiationHeaders(false, '"etag-1"');
		expect(anonymous.Vary).toBe('Accept, Cookie');
		expect(anonymous['Cache-Control']).toBe(PUBLIC_DOCS_CACHE_CONTROL);
		expect(anonymous.ETag).toBe('"etag-1"');
		const authenticated = getPublicDocsMarkdownNegotiationHeaders(true, '"etag-1"');
		expect(authenticated.Vary).toBe('Accept, Cookie');
		expect(authenticated['Cache-Control']).toBe('private, no-store');
		expect(authenticated.ETag).toBeUndefined();
	});

	it('keeps the contextual menu CSP-safe, accessible, and free of inline script/XSS sinks', async () => {
		const source = await readFile(
			path.resolve('src/lib/components/docs/PublicPageActions.svelte'),
			'utf8'
		);
		for (const label of [
			'Page actions',
			'Copy page',
			'View as Markdown',
			'Open in ChatGPT',
			'Open in Claude',
			'Open in Perplexity',
			'Copy MCP URL',
			'Add to Cursor',
			'Add to VS Code'
		]) {
			expect(source, label).toContain(label);
		}
		expect(source).toContain('rel="noopener noreferrer"');
		expect(source).toContain('aria-live="polite"');
		expect(source).toContain('aria-label="Open page actions"');
		expect(source).toContain('role="group"');
		expect(source).not.toContain('{@html');
		expect(source).not.toMatch(/javascript\s*:/i);
		expect(source).not.toMatch(/onclick="/);
		expect(source.match(/<script/g) ?? []).toHaveLength(1);

		const pageSource = await readFile(
			path.resolve('src/lib/components/docs/PublicDocsPage.svelte'),
			'utf8'
		);
		expect(pageSource).toContain('<PublicPageActions {pageData} />');
	});
});

describe.skipIf(!hasTestDatabaseUrl())('T-19 routes: negotiation, Link headers and copy-markdown', () => {
	beforeAll(async () => {
		await resetTestDatabase();
		const now = new Date().toISOString();
		// The seeded welcome page is workspace-visible; make it public so the
		// workspace root resolves through the anonymous docs reader.
		await getPool().query(
			`UPDATE pages SET visibility = 'public'
			 WHERE slug = 'home' AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`
		);
		await insertPage({
			...basePage,
			path: 'docs/public',
			title: 'Public Page',
			content: CANARY.public
		});
		await insertPage({
			...basePage,
			path: 'docs/draft',
			title: 'Draft Page',
			content: CANARY.draft,
			publishState: 'draft'
		});
		await insertPage({
			...basePage,
			path: 'docs/private',
			title: 'Private Page',
			content: CANARY.private,
			visibility: 'private'
		});
		await insertPage({
			...basePage,
			path: 'secret/excluded',
			title: 'Excluded Page',
			content: CANARY.excluded
		});
		await insertWorkspace({
			slug: OTHER_WORKSPACE,
			name: 'Other Workspace',
			description: '',
			icon: '',
			homePath: 'home',
			showDraftsInSidebar: false,
			isDefault: false,
			now
		});
		await insertPage({
			...basePage,
			workspaceId: OTHER_WORKSPACE,
			path: 'docs/public',
			title: 'Other Workspace Page',
			content: CANARY.otherWorkspace
		});
		await getPool().query(
			`INSERT INTO organizations (id, name, slug) VALUES ($1, 'T19 Org B', 't19-org-b')`,
			[ORG_B_ID]
		);
		await runWithTenantContext({ orgId: ORG_B_ID, source: 'session' }, () =>
			withTx(async () => {
				await insertWorkspace({
					organizationId: ORG_B_ID,
					slug: ORG_B_WORKSPACE,
					name: 'Org B Docs',
					description: '',
					icon: '',
					homePath: 'home',
					showDraftsInSidebar: false,
					isDefault: true,
					now
				});
				await insertPage({
					...basePage,
					workspaceId: ORG_B_WORKSPACE,
					path: 'docs/public',
					title: 'Org B Page',
					content: CANARY.orgB
				});
			})
		);
		await updateWorkspaceDocsManifest('default', { exclude: ['secret/*'] });
		const signup = await signupNativeUser({
			email: 't19-neg-auth@local.kb',
			name: 'T19 Neg Auth',
			password: 'password123',
			role: 'admin',
			avatarColor: '#0ea5e9'
		});
		authToken = signup.accessToken;
	});

	beforeEach(() => {
		resetRouteRateLimitsForTests();
		resetCacheStoreForTests();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('serves Markdown through the docs HTML route only for a strict Accept preference', async () => {
		const markdown = await invokeHandle('/w/default/docs/public', {
			accept: 'text/markdown;q=0.9, text/html;q=0.8'
		});
		expect(markdown.resolved).toBe(false);
		expect(markdown.response.status).toBe(200);
		expect(markdown.response.headers.get('content-type')).toBe(
			PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE
		);
		const vary = (markdown.response.headers.get('vary') ?? '').toLowerCase();
		expect(vary).toContain('accept');
		expect(vary).toContain('cookie');
		expect(markdown.response.headers.get('cache-control')).toBe(PUBLIC_DOCS_CACHE_CONTROL);
		expect(markdown.response.headers.get('etag')).toBeTruthy();
		expect(await markdown.response.text()).toContain(CANARY.public);

		for (const accept of [
			'text/markdown, text/html',
			'text/markdown;q=0.8, text/html;q=0.8',
			'text/markdown;q=0.7, text/html;q=0.8',
			'text/markdown;q=0.8, */*;q=0.8',
			'*/*',
			'text/*',
			'text/markdown;q=0',
			'text/html'
		]) {
			const fallback = await invokeHandle('/w/default/docs/public', { accept });
			expect(fallback.resolved, accept).toBe(true);
			expect(fallback.response.headers.get('content-type')).toContain('text/html');
		}
		const absent = await invokeHandle('/w/default/docs/public');
		expect(absent.resolved).toBe(true);
	});

	it('returns Markdown for the workspace home and honors ETag/304 for anonymous callers', async () => {
		const home = await invokeHandle('/w/default', { accept: 'text/markdown' });
		expect(home.resolved).toBe(false);
		expect(home.response.status).toBe(200);
		expect(home.response.headers.get('content-type')).toBe(PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE);
		expect(await home.response.text()).toContain('Welcome to Your Local Wiki KB');

		const first = await invokeHandle('/w/default/docs/public', { accept: 'text/markdown' });
		const etag = first.response.headers.get('etag') ?? '';
		expect(etag).toBeTruthy();
		await first.response.text();
		const cached = await invokeHandle('/w/default/docs/public', {
			accept: 'text/markdown',
			ifNoneMatch: etag
		});
		expect(cached.response.status).toBe(304);
		expect(cached.response.headers.get('etag')).toBe(etag);
		expect((cached.response.headers.get('vary') ?? '').toLowerCase()).toContain('accept');
		expect(cached.resolved).toBe(false);
	});

	it('keeps authenticated Markdown private/no-store without ETag', async () => {
		expect(authToken).toBeTruthy();
		const authenticated = await invokeHandle('/w/default/docs/public', {
			accept: 'text/markdown',
			token: authToken
		});
		expect(authenticated.resolved).toBe(false);
		expect(authenticated.response.status).toBe(200);
		expect(authenticated.response.headers.get('content-type')).toBe(
			PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE
		);
		expect(authenticated.response.headers.get('cache-control')).toBe('private, no-store');
		const vary = (authenticated.response.headers.get('vary') ?? '').toLowerCase();
		expect(vary).toContain('accept');
		expect(vary).toContain('cookie');
		expect(authenticated.response.headers.get('etag')).toBeNull();
		expect(await authenticated.response.text()).toContain(CANARY.public);
	});

	it('returns an identical 404 for private/draft/excluded/cross-org/missing Markdown requests', async () => {
		const cases: Array<{ pathname: string; canary: string }> = [
			{ pathname: '/w/default/docs/private', canary: CANARY.private },
			{ pathname: '/w/default/docs/draft', canary: CANARY.draft },
			{ pathname: '/w/default/secret/excluded', canary: CANARY.excluded },
			{ pathname: `/w/${ORG_B_WORKSPACE}/docs/public`, canary: CANARY.orgB },
			{ pathname: '/w/default/docs/missing', canary: '' },
			{ pathname: '/w/no-such-workspace/docs/public', canary: '' }
		];
		for (const testCase of cases) {
			const result = await invokeHandle(testCase.pathname, { accept: 'text/markdown' });
			expect(result.resolved, testCase.pathname).toBe(false);
			expect(result.response.status, testCase.pathname).toBe(404);
			const body = await result.response.text();
			expect(body).toBe('Not found');
			if (testCase.canary) expect(body).not.toContain(testCase.canary);
			expect(result.response.headers.get('link')).toBeNull();
		}
	});

	it('sets E4.6 Link only on resolved public HTML pages', async () => {
		const headers: Record<string, string> = {};
		const loaded = await loadDocsPage({
			params: { workspace: 'default', path: 'docs/public' },
			url: new URL('https://docs.example/w/default/docs/public'),
			locals: { user: null },
			setHeaders: (value: Record<string, string>) => Object.assign(headers, value)
		} as never);
		expect((loaded as { pageData?: { title?: string } }).pageData?.title).toBe('Public Page');
		expect(headers['Link']).toBe(
			'</llms.txt>; rel="llms", </w/default/docs/public.md>; rel="alternate"; type="text/markdown", </w/default/mcp>; rel="mcp"'
		);
		expect(headers['Vary']).toBe('Accept, Cookie');

		const deniedHeaders: Record<string, string> = {};
		await expect(
			loadDocsPage({
				params: { workspace: 'default', path: 'docs/private' },
				url: new URL('https://docs.example/w/default/docs/private'),
				locals: { user: null },
				setHeaders: (value: Record<string, string>) => Object.assign(deniedHeaders, value)
			} as never)
		).rejects.toMatchObject({ status: 404 });
		expect(deniedHeaders['Link']).toBeUndefined();

		const pageData = await loadDocsPage({
			params: { workspace: 'default', path: 'docs/public' },
			url: new URL('https://docs.example/w/default/docs/public'),
			locals: { user: null },
			setHeaders: () => undefined
		} as never);
		expect(
			(pageData as { pageData?: { contextual?: { enabled?: boolean } } }).pageData?.contextual
				?.enabled
		).toBe(true);
	});

	it('records copy_markdown in docs_events + events without raw IP', async () => {
		const before = await countCopyEvents();
		const clientIp = '203.0.113.77';
		const response = await invokeCopyMarkdown({
			body: { pagePath: 'docs/public' },
			client: clientIp
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ recorded: true });
		const after = await countCopyEvents();
		expect(after.docs).toBe(before.docs + 1);
		expect(after.events).toBe(before.events + 1);

		const docsRows = await getPool().query<{ page_path: string; metadata: string }>(
			`SELECT page_path, metadata::text AS metadata FROM docs_events
			 WHERE event_type = 'copy_markdown' ORDER BY created_at DESC LIMIT 1`
		);
		expect(docsRows.rows[0]?.page_path).toBe('docs/public');
		expect(docsRows.rows[0]?.metadata).not.toContain(clientIp);
		const eventRows = await getPool().query<{
			actor_kind: string;
			actor_id: string | null;
			path: string;
			meta: string;
		}>(
			`SELECT actor_kind, actor_id, path, meta::text AS meta FROM events
			 WHERE type = 'copy_markdown' ORDER BY created_at DESC LIMIT 1`
		);
		expect(eventRows.rows[0]).toMatchObject({
			actor_kind: 'human',
			actor_id: null,
			path: 'docs/public'
		});
		expect(eventRows.rows[0]?.meta).not.toContain(clientIp);
		expect(hashClientAddress(clientIp)).not.toContain(clientIp);

		// `path` is accepted as an alias for the existing pagePath convention.
		const alias = await invokeCopyMarkdown({ body: { path: 'docs/public' } });
		expect(alias.status).toBe(200);
	});

	it('returns uniform 404s for non-public pages and unknown workspaces', async () => {
		const cases: Array<{ workspace?: string; pagePath: string; canary: string }> = [
			{ pagePath: 'docs/private', canary: CANARY.private },
			{ pagePath: 'docs/draft', canary: CANARY.draft },
			{ pagePath: 'secret/excluded', canary: CANARY.excluded },
			{ workspace: ORG_B_WORKSPACE, pagePath: 'docs/public', canary: CANARY.orgB },
			{ pagePath: 'docs/missing', canary: '' },
			{ workspace: 'no-such-workspace', pagePath: 'docs/public', canary: '' },
			{ pagePath: '../escape', canary: '' }
		];
		for (const testCase of cases) {
			const response = await invokeCopyMarkdown({
				...(testCase.workspace ? { workspace: testCase.workspace } : {}),
				body: { pagePath: testCase.pagePath }
			});
			expect(response.status, testCase.pagePath).toBe(404);
			const body = await response.text();
			expect(body).toBe('Not found');
			if (testCase.canary) expect(body).not.toContain(testCase.canary);
			expect(response.headers.get('cache-control')).toBe('no-store');
		}
	});

	it('rejects malformed payloads with 400 and oversized bodies with 413', async () => {
		expect((await invokeCopyMarkdown({ rawBody: '{not json' })).status).toBe(400);
		expect((await invokeCopyMarkdown({ body: {} })).status).toBe(400);
		expect((await invokeCopyMarkdown({ body: { pagePath: 42 } })).status).toBe(400);

		const oversized = await invokeCopyMarkdown({
			rawBody: JSON.stringify({ pagePath: 'docs/public', padding: 'x'.repeat(5000) })
		});
		expect(oversized.status).toBe(413);
		expect(await oversized.text()).toBe('Payload too large');

		const declared = await invokeCopyMarkdown({
			body: { pagePath: 'docs/public' },
			headers: { 'content-length': '999999' }
		});
		expect(declared.status).toBe(413);
	});

	it('enforces the env-configurable hashed-IP rate limit with Retry-After', async () => {
		const saved = {
			rate: process.env.COPY_MARKDOWN_RATE_LIMIT_PER_MIN,
			body: process.env.COPY_MARKDOWN_MAX_BODY_BYTES
		};
		process.env.COPY_MARKDOWN_RATE_LIMIT_PER_MIN = '2';
		resetRouteRateLimitsForTests();
		try {
			expect(resolvePublicCopyMarkdownLimits().requestsPerMinute).toBe(2);
			expect((await invokeCopyMarkdown({ body: { pagePath: 'docs/public' } })).status).toBe(200);
			expect((await invokeCopyMarkdown({ body: { pagePath: 'docs/public' } })).status).toBe(200);
			const limited = await invokeCopyMarkdown({ body: { pagePath: 'docs/public' } });
			expect(limited.status).toBe(429);
			expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
			// A different hashed-IP bucket keeps its own quota.
			expect(
				(await invokeCopyMarkdown({ body: { pagePath: 'docs/public' }, client: '198.51.100.4' }))
					.status
			).toBe(200);
		} finally {
			if (saved.rate === undefined) delete process.env.COPY_MARKDOWN_RATE_LIMIT_PER_MIN;
			else process.env.COPY_MARKDOWN_RATE_LIMIT_PER_MIN = saved.rate;
			if (saved.body === undefined) delete process.env.COPY_MARKDOWN_MAX_BODY_BYTES;
			else process.env.COPY_MARKDOWN_MAX_BODY_BYTES = saved.body;
			resetRouteRateLimitsForTests();
		}
		expect(
			resolvePublicCopyMarkdownLimits({
				COPY_MARKDOWN_RATE_LIMIT_PER_MIN: '7',
				COPY_MARKDOWN_MAX_BODY_BYTES: '512'
			})
		).toEqual({ requestsPerMinute: 7, maxBodyBytes: 512 });
		expect(
			resolvePublicCopyMarkdownLimits({
				COPY_MARKDOWN_RATE_LIMIT_PER_MIN: 'not-a-number',
				COPY_MARKDOWN_MAX_BODY_BYTES: '-1'
			})
		).toEqual({ requestsPerMinute: 30, maxBodyBytes: 4096 });
	});
});
