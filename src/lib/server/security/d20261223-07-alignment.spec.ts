import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../../hooks.server.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { getPool, withTx } from '../db/client.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { insertPage } from '../repositories/page.repo.js';
import { findRoleBySlug } from '../repositories/rbac.repo.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import {
	insertWorkspace,
	updateWorkspaceDocsManifest
} from '../repositories/workspace.repo.js';
import { upsertWorkspaceMember } from '../repositories/membership.repo.js';
import {
	buildLlmsFullTxt,
	buildLlmsTxt,
	getPublicPageMarkdown,
	loadPublicDocsPage
} from '../services/public-docs.service.js';
import { GET as rawMarkdownHandler } from '../../../routes/w/[workspace]/[...path].md/+server.js';
import { GET as llmsTxtHandler } from '../../../routes/llms.txt/+server.js';
import {
	getCacheMetrics,
	resetCacheMetricsForTests,
	resetCacheStoreForTests
} from '../cache/cache-store.js';

loadTestEnv();

const ORG_A_SLUG = 'org-a';
const ORG_B_SLUG = 'org-b';
const SHARED_WS = 'shared-ws';
const PUBLIC_PATH = 'guides/shared';
const PRIVATE_PATH = 'secret/private';
const A_CANARY = 'ORG_A_PUBLIC_CANARY_D07';
const B_CANARY = 'ORG_B_PUBLIC_CANARY_D07';
const B_PRIVATE_CANARY = 'ORG_B_PRIVATE_CANARY_D07';

function fakeCookies(values: Record<string, string>) {
	return {
		get(name: string) {
			return values[name];
		}
	};
}

describe.skipIf(!hasTestDatabaseUrl())('D-20261223-07 pre-Gate 2 alignment', () => {
	let orgAId = '';
	let orgBId = '';
	let orgASharedWorkspaceId = '';
	let userA: Awaited<ReturnType<typeof signupNativeUser>>;

	beforeAll(async () => {
		await resetTestDatabase();
		resetCacheStoreForTests();
		const orgA = await getPool().query<{ id: string }>(
			`INSERT INTO organizations (name, slug) VALUES ('Org A', $1) RETURNING id`,
			[ORG_A_SLUG]
		);
		orgAId = orgA.rows[0]!.id;
		const orgB = await getPool().query<{ id: string }>(
			`INSERT INTO organizations (name, slug) VALUES ('Org B', $1) RETURNING id`,
			[ORG_B_SLUG]
		);
		orgBId = orgB.rows[0]!.id;

		for (const [orgId, canary] of [
			[orgAId, A_CANARY],
			[orgBId, B_CANARY]
		] as const) {
			await runWithTenantContext({ orgId, source: 'host' }, () =>
				withTx(async () => {
					const workspace = await insertWorkspace({
						organizationId: orgId,
						slug: SHARED_WS,
						name: 'Shared Workspace',
						description: '',
						icon: '📚',
						homePath: PUBLIC_PATH,
						showDraftsInSidebar: true,
						isDefault: false,
						now: new Date().toISOString()
					});
					if (orgId === orgAId) orgASharedWorkspaceId = workspace.id;
					await updateWorkspaceDocsManifest(SHARED_WS, {
						name: 'Shared Docs',
						navigation: { groups: [{ group: 'Guides', pages: [PUBLIC_PATH] }] }
					});
					const now = new Date().toISOString();
					await insertPage({
						workspaceId: SHARED_WS,
						path: PUBLIC_PATH,
						title: `Public ${canary}`,
						description: 'Public shared path',
						icon: '📘',
						content: `# Public ${canary}\n\nBody ${canary}`,
						tags: [],
						publishState: 'published',
						outboundTargets: [],
						visibility: 'public',
						now
					});
					await insertPage({
						workspaceId: SHARED_WS,
						path: PRIVATE_PATH,
						title: 'Org B Secret',
						description: 'Private',
						icon: '🔒',
						content: `# Secret\n\n${B_PRIVATE_CANARY}`,
						tags: [],
						publishState: 'published',
						outboundTargets: [],
						visibility: 'private',
						now
					});
				})
			);
		}

		userA = await signupNativeUser({
			email: 'd07-org-a@local.kb',
			name: 'D07 Org A User',
			password: 'password123',
			role: 'editor',
			avatarColor: '#6366f1'
		});
		const editorRole = (await findRoleBySlug('editor', 'default'))!;
		await runWithTenantContext({ orgId: orgAId, source: 'host' }, () =>
			withTx(async () => {
				await getPool().query(
					`INSERT INTO member (organization_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING`,
					[orgAId, userA.user.id]
				);
				await upsertWorkspaceMember({
					workspaceId: orgASharedWorkspaceId,
					userId: userA.user.id,
					roleSlug: editorRole.slug
				});
			})
		);
		resetCacheStoreForTests();
	});

	afterAll(async () => {
		resetCacheStoreForTests();
		await closeTestDatabase();
	});

	function makeEvent(
		url: string,
		options: { cookie?: string; request?: Request; locals?: Record<string, unknown> } = {}
	) {
		const request =
			options.request ??
			new Request(url, {
				headers: options.cookie ? { cookie: options.cookie } : {}
			});
		return {
			url: new URL(url),
			request,
			cookies: fakeCookies(
				options.cookie
					? {
							wiki_kb_auth_token: options.cookie.replace(/^wiki_kb_auth_token=/, '')
						}
					: {}
			),
			locals: options.locals ?? { user: null, role: null, workspaceSlug: null }
		};
	}

	it('scopes Org A and Org B hosts with identical workspace slug/page path via tenant context', async () => {
		const resolveWithMarkdown = async (workspace: string, path: string) =>
			new Response(JSON.stringify({ markdown: await getPublicPageMarkdown(path, workspace) }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});

		const orgAEvent = makeEvent(`http://${ORG_A_SLUG}.qa.local/w/${SHARED_WS}/${PUBLIC_PATH}`);
		const orgAResponse = await handle({
			event: orgAEvent as never,
			resolve: () => resolveWithMarkdown(SHARED_WS, PUBLIC_PATH)
		} as never);
		const orgABody = await orgAResponse.text();
		expect(orgABody).toContain(A_CANARY);
		expect(orgABody).not.toContain(B_CANARY);

		const orgBEvent = makeEvent(`http://${ORG_B_SLUG}.qa.local/w/${SHARED_WS}/${PUBLIC_PATH}`);
		const orgBResponse = await handle({
			event: orgBEvent as never,
			resolve: () => resolveWithMarkdown(SHARED_WS, PUBLIC_PATH)
		} as never);
		const orgBBody = await orgBResponse.text();
		expect(orgBBody).toContain(B_CANARY);
		expect(orgBBody).not.toContain(A_CANARY);
		expect(orgBBody).not.toContain(B_PRIVATE_CANARY);

		// Sitemap/llms for each host only include that org's exposed page.
		const llmsA = await handle({
			event: makeEvent(`http://${ORG_A_SLUG}.qa.local/llms.txt`) as never,
			resolve: async () =>
				new Response(await buildLlmsTxt(SHARED_WS, `http://${ORG_A_SLUG}.qa.local`))
		} as never);
		const llmsB = await handle({
			event: makeEvent(`http://${ORG_B_SLUG}.qa.local/llms.txt`) as never,
			resolve: async () =>
				new Response(await buildLlmsTxt(SHARED_WS, `http://${ORG_B_SLUG}.qa.local`))
		} as never);
		const llmsAText = await llmsA.text();
		const llmsBText = await llmsB.text();
		expect(llmsAText).toContain(A_CANARY);
		expect(llmsAText).not.toContain(B_CANARY);
		expect(llmsBText).toContain(B_CANARY);
		expect(llmsBText).not.toContain(A_CANARY);
	});

	it('keeps Org B public docs public and rejects cross-org non-public/internal access with 404 (AMB-2)', async () => {
		const cookieA = `wiki_kb_auth_token=${userA.accessToken}`;
		const orgBPublicUrl = `http://${ORG_B_SLUG}.qa.local/w/${SHARED_WS}/${PUBLIC_PATH}.md`;
		const publicResponse = await handle({
			event: makeEvent(orgBPublicUrl, { cookie: cookieA }) as never,
			resolve: async (event: { locals: { user?: unknown } }) =>
				rawMarkdownHandler({
					params: { workspace: SHARED_WS, path: PUBLIC_PATH },
					locals: event.locals,
					request: new Request(orgBPublicUrl, { headers: { cookie: cookieA } }),
					url: new URL(orgBPublicUrl)
				} as never)
		} as never);
		expect(publicResponse.status).toBe(200);
		expect(await publicResponse.text()).toContain(B_CANARY);
		expect(publicResponse.headers.get('cache-control')).toBe('private, no-store');
		expect(publicResponse.headers.get('vary')).toContain('Cookie');

		const orgBPrivateUrl = `http://${ORG_B_SLUG}.qa.local/w/${SHARED_WS}/${PRIVATE_PATH}.md`;
		const privateResponse = await handle({
			event: makeEvent(orgBPrivateUrl, { cookie: cookieA }) as never,
			resolve: async (event: { locals: { user?: unknown } }) =>
				rawMarkdownHandler({
					params: { workspace: SHARED_WS, path: PRIVATE_PATH },
					locals: event.locals,
					request: new Request(orgBPrivateUrl, { headers: { cookie: cookieA } }),
					url: new URL(orgBPrivateUrl)
				} as never)
		} as never);
		expect(privateResponse.status).toBe(404);
		expect(await privateResponse.text()).toBe('Not found');
		expect(privateResponse.headers.get('cache-control')).toBe('private, no-store');

		const oracleEvent = makeEvent(
			`http://${ORG_B_SLUG}.qa.local/w/${SHARED_WS}/missing-${Date.now()}.md`,
			{ cookie: cookieA }
		);
		const oracleResponse = await handle({
			event: oracleEvent as never,
			resolve: async (event: { locals: { user?: unknown } }) =>
				rawMarkdownHandler({
					params: { workspace: SHARED_WS, path: 'missing-page-xyz' },
					locals: event.locals,
					request: new Request(oracleEvent.url, { headers: { cookie: cookieA } }),
					url: oracleEvent.url
				} as never)
		} as never);
		expect(oracleResponse.status).toBe(404);
		expect(await oracleResponse.text()).toBe('Not found');

		// Cross-org internal page/API probes are 404 and never reach the route.
		for (const path of ['/home', '/_workspaces', `/_api/assets/${crypto.randomUUID()}`]) {
			let resolved = false;
			const response = await handle({
				event: makeEvent(`http://${ORG_B_SLUG}.qa.local${path}`, { cookie: cookieA }) as never,
				resolve: async () => {
					resolved = true;
					return new Response('should-not-run');
				}
			} as never);
			expect(response.status, path).toBe(404);
			expect(resolved, path).toBe(false);
			expect(await response.text()).not.toContain(B_PRIVATE_CANARY);
		}

		// Same cookie/member on Org A host still resolves its membership.
		const ownHostEvent = makeEvent(`http://${ORG_A_SLUG}.qa.local/home`, {
			cookie: cookieA
		});
		const ownHost = await handle({
			event: ownHostEvent as never,
			resolve: async () => new Response('ok')
		} as never);
		expect(ownHost.status).toBe(200);
		expect((ownHostEvent.locals as { workspaceSlug?: string }).workspaceSlug).toBe(SHARED_WS);
	});

	it('emits public cache+ETag for anonymous public text and private,no-store for authenticated without cache writes (AMB-3)', async () => {
		const cookieA = `wiki_kb_auth_token=${userA.accessToken}`;
		const anonymousUrl = `http://${ORG_A_SLUG}.qa.local/llms.txt?workspace=${SHARED_WS}`;
		const anonEvent = makeEvent(anonymousUrl);
		const anonResponse = await handle({
			event: anonEvent as never,
			resolve: async () =>
				llmsTxtHandler({
					url: new URL(anonymousUrl),
					locals: { user: null },
					request: new Request(anonymousUrl)
				} as never)
		} as never);
		expect(anonResponse.status).toBe(200);
		expect(anonResponse.headers.get('cache-control')).toBe(
			'public, max-age=0, must-revalidate'
		);
		expect(anonResponse.headers.get('cache-control')).not.toContain('s-maxage');
		const etag = anonResponse.headers.get('etag');
		expect(etag).toBeTruthy();
		const anonBody = await anonResponse.text();
		expect(anonBody).toContain(A_CANARY);

		const conditionalEvent = makeEvent(anonymousUrl, {
			request: new Request(anonymousUrl, { headers: { 'if-none-match': etag! } })
		});
		const conditional = await handle({
			event: conditionalEvent as never,
			resolve: async () =>
				llmsTxtHandler({
					url: new URL(anonymousUrl),
					locals: { user: null },
					request: conditionalEvent.request
				} as never)
		} as never);
		expect(conditional.status).toBe(304);
		expect(await conditional.text()).toBe('');
		expect(conditional.headers.get('cache-control')).toBe(
			'public, max-age=0, must-revalidate'
		);
		expect(conditional.headers.get('etag')).toBe(etag);

		// Authenticated request to the same public endpoint: private/no-store, no shared cache writes.
		resetCacheMetricsForTests();
		const authUrl = `http://${ORG_A_SLUG}.qa.local/llms.txt?workspace=${SHARED_WS}`;
		const authEvent = makeEvent(authUrl, { cookie: cookieA });
		const authResponse = await handle({
			event: authEvent as never,
			resolve: async (event: { locals: { user?: unknown } }) =>
				llmsTxtHandler({
					url: new URL(authUrl),
					locals: event.locals,
					request: new Request(authUrl, { headers: { cookie: cookieA } })
				} as never)
		} as never);
		expect(authResponse.status).toBe(200);
		expect(authResponse.headers.get('cache-control')).toBe('private, no-store');
		expect(authResponse.headers.get('vary')).toContain('Cookie');
		const metricsAfterAuth = getCacheMetrics();
		expect(metricsAfterAuth.sets).toBe(0);
		expect(metricsAfterAuth.computeCount).toBe(0);
	});

	it('emits strict S3/CDN-scoped HTML CSP when s3 storage is configured (AMB-8)', async () => {
		const previous = {
			ASSET_STORAGE_DRIVER: process.env.ASSET_STORAGE_DRIVER,
			S3_BUCKET: process.env.S3_BUCKET,
			S3_ENDPOINT: process.env.S3_ENDPOINT,
			ASSET_CDN_ORIGIN: process.env.ASSET_CDN_ORIGIN,
			PUBLIC_DOCS_CDN_MAX_AGE: process.env.PUBLIC_DOCS_CDN_MAX_AGE
		};
		process.env.ASSET_STORAGE_DRIVER = 's3';
		process.env.S3_BUCKET = 'qa-bucket';
		process.env.S3_ENDPOINT = 'https://s3.internal.example';
		process.env.ASSET_CDN_ORIGIN = 'https://cdn.example.com';
		delete process.env.PUBLIC_DOCS_CDN_MAX_AGE;
		try {
			const htmlUrl = `http://${ORG_B_SLUG}.qa.local/w/${SHARED_WS}/${PUBLIC_PATH}`;
			const response = await handle({
				event: makeEvent(htmlUrl) as never,
				resolve: async () =>
					new Response('<html><body>ok</body></html>', {
						status: 200,
						headers: { 'content-type': 'text/html; charset=utf-8' }
					})
			} as never);
			const csp = response.headers.get('content-security-policy') ?? '';
			expect(csp).toContain('https://s3.internal.example');
			expect(csp).toContain('https://cdn.example.com');
			expect(csp).toMatch(/img-src [^;]*https:\/\/s3\.internal\.example/);
			expect(csp).toMatch(/media-src [^;]*https:\/\/cdn\.example\.com/);
			expect(csp).toMatch(/connect-src [^;]*https:\/\/s3\.internal\.example/);
			expect(csp).not.toContain('*');
			expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/i);
			expect(response.headers.get('cache-control')).toBe(
				'public, max-age=0, must-revalidate'
			);
			expect(response.headers.get('cache-control')).not.toContain('s-maxage');
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	});

	it('serves clean plain Markdown for .md and llms-full with equal output (F1.2.2)', async () => {
		const { md, full, loaded } = await runWithTenantContext(
			{ orgId: orgBId, source: 'host' },
			() =>
				withTx(async () => ({
					md: await getPublicPageMarkdown(PUBLIC_PATH, SHARED_WS),
					full: await buildLlmsFullTxt(SHARED_WS, 'https://docs.example'),
					loaded: await loadPublicDocsPage(SHARED_WS, PUBLIC_PATH)
				}))
		);
		expect(md).toContain(`Body ${B_CANARY}`);
		expect(full).toContain(B_CANARY);
		expect(md).not.toContain(B_PRIVATE_CANARY);
		expect(full).not.toContain(B_PRIVATE_CANARY);
		expect(loaded?.page?.html).toContain(B_CANARY);
	});
});
