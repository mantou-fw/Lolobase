import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../../hooks.server.js';
import { GET as getLlmsTxt } from '../../../routes/llms.txt/+server.js';
import { GET as getLlmsFullTxt } from '../../../routes/llms-full.txt/+server.js';
import { GET as getSkillMd } from '../../../routes/skill.md/+server.js';
import { GET as getRawMarkdown } from '../../../routes/w/[workspace]/[...path].md/+server.js';
import { AGENT_API_ENDPOINTS } from '../../domain/mcp/mcp-guide.js';
import { buildMarkdownDownloadName, buildRawMarkdownUrl } from '../../domain/page/page-markdown.js';
import { handleMcpRpcMessage } from '../mcp/protocol.js';
import { MCP_TOOLS } from '../mcp/tools.js';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { insertPage } from '../repositories/page.repo.js';
import { insertRole } from '../repositories/rbac.repo.js';
import { signupNativeUser } from '../repositories/user.repo.js';
import { insertWorkspace } from '../repositories/workspace.repo.js';
import { authenticateMcpBearerToken, createMcpToken } from './mcp-token.service.js';
import {
	PUBLIC_DOCS_CACHE_CONTROL,
	PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE,
	PUBLIC_DOCS_TEXT_CONTENT_TYPE,
	buildLlmsFullTxt,
	buildLlmsTxt,
	buildSkillMarkdown,
	findPublicPageRecord,
	getPublicPageMarkdown,
	getPublicPages,
	resolvePublicWorkspaceSlug
} from './public-docs.service.js';

loadTestEnv();

type AnyHandler = (event: { url: URL; params?: Record<string, string> }) => Promise<Response>;

async function invoke(
	handler: unknown,
	pathname: string,
	params: Record<string, string> = {}
): Promise<Response> {
	const url = new URL(pathname, 'https://docs.example');
	return (handler as AnyHandler)({ url, params });
}

function collectNavPaths(nodes: Array<{ path: string; children?: unknown[] }>): string[] {
	const paths: string[] = [];
	for (const node of nodes) {
		paths.push(node.path);
		if (Array.isArray(node.children)) {
			paths.push(...collectNavPaths(node.children as Array<{ path: string; children?: unknown[] }>));
		}
	}
	return paths;
}

function toolText(response: Awaited<ReturnType<typeof handleMcpRpcMessage>>): string {
	return (response?.result as { content: { text: string }[] }).content[0].text;
}

describe.skipIf(!hasTestDatabaseUrl())('Phase 4: agent-ready public docs and MCP tools', () => {
	const otherWorkspace = 'public-docs-other';

	beforeAll(async () => {
		await resetTestDatabase();
		await insertWorkspace({
			slug: otherWorkspace,
			name: 'Public Docs Other',
			description: '',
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
			description: 'Guide for agents',
			icon: '',
			content: '# Public Guide\n\nPUBLIC_GUIDE_CONTENT links [[docs/workspace-only]].',
			tags: ['agent-docs'],
			publishState: 'published',
			outboundTargets: ['docs/workspace-only'],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/public-second',
			title: 'Public Second',
			description: 'Second public doc',
			icon: '',
			content: 'PUBLIC_SECOND_CONTENT',
			tags: ['agent-docs'],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/public-draft',
			title: 'Public Draft',
			description: 'Draft must not be exposed',
			icon: '',
			content: 'PUBLIC_DRAFT_CONTENT',
			tags: [],
			publishState: 'draft',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: 'default',
			path: 'docs/workspace-only',
			title: 'Workspace Only',
			description: 'Workspace members only',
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
			path: 'docs/private-only',
			title: 'Private Only',
			description: 'Private management page',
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
			path: 'secret/denied',
			title: 'Secret Denied',
			description: 'Denied by page rule',
			icon: '',
			content: 'SECRET_DENIED_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'workspace'
		});
		await insertPage({
			workspaceId: otherWorkspace,
			path: 'docs/public-guide',
			title: 'Other Public Guide',
			description: 'Other workspace version',
			icon: '',
			content: 'OTHER_GUIDE_CONTENT',
			tags: ['other-only'],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: otherWorkspace,
			path: 'docs/public-other',
			title: 'Other Workspace Doc',
			description: 'Only visible in other workspace',
			icon: '',
			content: 'OTHER_WORKSPACE_CONTENT',
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});

		await insertRole({
			slug: 'docs-restricted',
			name: 'Docs Restricted',
			description: 'Can read docs except secret subtree',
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
			now
		});
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('repository/service exposes only visibility=public pages within one workspace', async () => {
		expect(resolvePublicWorkspaceSlug(undefined)).toBe('default');
		expect(resolvePublicWorkspaceSlug('')).toBe('default');
		expect(resolvePublicWorkspaceSlug('Default')).toBe('default');
		expect(resolvePublicWorkspaceSlug('bad!slug')).toBe('');

		const publicPages = await getPublicPages('default');
		const paths = publicPages.map((page) => page.path);
		expect(paths).toContain('docs/public-guide');
		expect(paths).toContain('docs/public-second');
		expect(paths).not.toContain('docs/workspace-only');
		expect(paths).not.toContain('docs/private-only');
		expect(paths).not.toContain('docs/public-draft');
		expect(paths).not.toContain('secret/denied');
		expect(paths).not.toContain('docs/public-other');

		const record = await findPublicPageRecord('docs/public-guide', 'default');
		expect(record?.title).toBe('Public Guide');
		expect(record).not.toHaveProperty('workspaceId');
		expect(record).not.toHaveProperty('frontmatter');
		expect(record).not.toHaveProperty('visibility');

		expect(await getPublicPageMarkdown('docs/public-guide', 'default')).toContain(
			'PUBLIC_GUIDE_CONTENT'
		);
		expect(await getPublicPageMarkdown('docs/workspace-only', 'default')).toBeNull();
		expect(await getPublicPageMarkdown('docs/private-only', 'default')).toBeNull();
		expect(await getPublicPageMarkdown('docs/public-draft', 'default')).toBeNull();
		expect(await getPublicPageMarkdown('secret/denied', 'default')).toBeNull();
		expect(await getPublicPageMarkdown('docs/missing', 'default')).toBeNull();
		expect(await getPublicPageMarkdown('docs/public-other', 'default')).toBeNull();
		expect(await getPublicPageMarkdown('docs/public-guide', otherWorkspace)).toContain(
			'OTHER_GUIDE_CONTENT'
		);
	});

	it('builds llms.txt, llms-full.txt, and skill.md with workspace isolation and no private data', async () => {
		const llms = await buildLlmsTxt('default', 'https://docs.example');
		expect(llms).toContain(
			'[Public Guide](https://docs.example/w/default/docs/public-guide.md): Guide for agents'
		);
		expect(llms).toContain('https://docs.example/w/default/docs/public-second.md');
		expect(llms).not.toContain('Workspace Only');
		expect(llms).not.toContain('Private Only');
		expect(llms).not.toContain('Other Workspace Doc');
		expect(llms).not.toContain('WORKSPACE_ONLY_CONTENT');
		expect(llms).not.toContain('PRIVATE_ONLY_CONTENT');
		expect(llms).not.toContain('OTHER_WORKSPACE_CONTENT');

		const fullDefault = await buildLlmsFullTxt('default', 'https://docs.example');
		expect(fullDefault).toContain('# Public Guide');
		expect(fullDefault).toContain('PUBLIC_GUIDE_CONTENT');
		expect(fullDefault).toContain('PUBLIC_SECOND_CONTENT');
		expect(fullDefault).not.toContain('WORKSPACE_ONLY_CONTENT');
		expect(fullDefault).not.toContain('PRIVATE_ONLY_CONTENT');
		expect(fullDefault).not.toContain('PUBLIC_DRAFT_CONTENT');
		expect(fullDefault).not.toContain('SECRET_DENIED_CONTENT');
		expect(fullDefault).not.toContain('OTHER_GUIDE_CONTENT');
		expect(fullDefault).not.toContain('OTHER_WORKSPACE_CONTENT');

		// Safe default when workspace omitted: default workspace only, never all tenants.
		const fullOmitted = await buildLlmsFullTxt();
		expect(fullOmitted).toContain('PUBLIC_GUIDE_CONTENT');
		expect(fullOmitted).not.toContain('OTHER_WORKSPACE_CONTENT');

		const fullOther = await buildLlmsFullTxt(otherWorkspace, 'https://docs.example');
		expect(fullOther).toContain('OTHER_GUIDE_CONTENT');
		expect(fullOther).toContain('OTHER_WORKSPACE_CONTENT');
		expect(fullOther).not.toContain('PUBLIC_GUIDE_CONTENT');

		const fullUnknown = await buildLlmsFullTxt('no-such-workspace');
		expect(fullUnknown).not.toContain('PUBLIC_GUIDE_CONTENT');
		expect(fullUnknown).not.toContain('OTHER_WORKSPACE_CONTENT');

		const skill = buildSkillMarkdown('https://docs.example');
		expect(skill).toContain('https://docs.example/llms.txt');
		expect(skill).toContain('https://docs.example/llms-full.txt');
		expect(skill).toContain('https://docs.example/skill.md');
		expect(skill).toContain('/w/{workspace}/{path}.md');
		expect(skill).toContain('https://docs.example/_mcp');
		expect(skill).toContain('search_docs');
		expect(skill).toContain('get_page_by_slug');
		expect(skill).toContain('list_nav_tree');
		expect(skill).toContain('list_api_endpoints');
		expect(skill).not.toContain('PRIVATE_ONLY_CONTENT');
	});

	it('HTTP route handlers set content types/cache headers and return uniform 404s', async () => {
		const llmsResponse = await invoke(getLlmsTxt, '/llms.txt?workspace=default');
		expect(llmsResponse.status).toBe(200);
		expect(llmsResponse.headers.get('content-type')).toBe(PUBLIC_DOCS_TEXT_CONTENT_TYPE);
		expect(llmsResponse.headers.get('cache-control')).toBe(PUBLIC_DOCS_CACHE_CONTROL);
		const llmsBody = await llmsResponse.text();
		expect(llmsBody).toContain('Public Guide');
		expect(llmsBody).toContain('/w/default/docs/public-guide.md');
		expect(llmsBody).not.toContain('Private Only');
		expect(llmsBody).not.toContain('WORKSPACE_ONLY_CONTENT');
		expect(llmsBody).not.toContain('OTHER_GUIDE_CONTENT');

		const fullResponse = await invoke(getLlmsFullTxt, '/llms-full.txt?workspace=default');
		expect(fullResponse.status).toBe(200);
		expect(fullResponse.headers.get('content-type')).toBe(PUBLIC_DOCS_TEXT_CONTENT_TYPE);
		expect(fullResponse.headers.get('cache-control')).toBe(PUBLIC_DOCS_CACHE_CONTROL);
		const fullBody = await fullResponse.text();
		expect(fullBody).toContain('PUBLIC_GUIDE_CONTENT');
		expect(fullBody).not.toContain('PRIVATE_ONLY_CONTENT');
		expect(fullBody).not.toContain('OTHER_WORKSPACE_CONTENT');

		const fullOtherResponse = await invoke(
			getLlmsFullTxt,
			`/llms-full.txt?workspace=${otherWorkspace}`
		);
		expect(fullOtherResponse.status).toBe(200);
		const fullOtherBody = await fullOtherResponse.text();
		expect(fullOtherBody).toContain('OTHER_WORKSPACE_CONTENT');
		expect(fullOtherBody).not.toContain('PUBLIC_GUIDE_CONTENT');

		const skillResponse = await invoke(getSkillMd, '/skill.md');
		expect(skillResponse.status).toBe(200);
		expect(skillResponse.headers.get('content-type')).toBe(PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE);
		expect(skillResponse.headers.get('cache-control')).toBe(PUBLIC_DOCS_CACHE_CONTROL);
		const skillBody = await skillResponse.text();
		expect(skillBody).toContain('llms.txt');
		expect(skillBody).toContain('llms-full.txt');
		expect(skillBody).toContain('/_mcp');
		expect(skillBody).toContain('Product Capabilities');

		const rawResponse = await invoke(
			getRawMarkdown,
			'/w/default/docs/public-guide.md',
			{ workspace: 'default', path: 'docs/public-guide' }
		);
		expect(rawResponse.status).toBe(200);
		expect(rawResponse.headers.get('content-type')).toBe(PUBLIC_DOCS_MARKDOWN_CONTENT_TYPE);
		expect(rawResponse.headers.get('cache-control')).toBe(PUBLIC_DOCS_CACHE_CONTROL);
		const rawBody = await rawResponse.text();
		expect(rawBody).toContain('PUBLIC_GUIDE_CONTENT');
		expect(rawBody).not.toContain('tags');
		expect(rawBody).not.toContain('frontmatter');

		for (const [workspace, pagePath] of [
			['default', 'docs/private-only'],
			['default', 'docs/workspace-only'],
			['default', 'docs/public-draft'],
			['default', 'docs/missing'],
			['default', 'docs/public-other'],
			['no-such-workspace', 'docs/public-guide']
		]) {
			const response = await invoke(
				getRawMarkdown,
				`/w/${workspace}/${pagePath}.md`,
				{ workspace, path: pagePath }
			);
			expect(response.status).toBe(404);
			expect(response.headers.get('cache-control')).toBe('no-store');
			const text = await response.text();
			expect(text).toBe('Not found');
			expect(text).not.toContain('PRIVATE_ONLY_CONTENT');
			expect(text).not.toContain('WORKSPACE_ONLY_CONTENT');
		}

		const otherRaw = await invoke(
			getRawMarkdown,
			`/w/${otherWorkspace}/docs/public-guide.md`,
			{ workspace: otherWorkspace, path: 'docs/public-guide' }
		);
		expect(otherRaw.status).toBe(200);
		expect(await otherRaw.text()).toContain('OTHER_GUIDE_CONTENT');
	});

	it('allows unauthenticated access to public docs paths in hooks while protecting internal routes', async () => {
		for (const pathname of [
			'/llms.txt',
			'/llms-full.txt',
			'/skill.md',
			'/sitemap.xml',
			'/w/default/docs/public-guide.md',
			'/w/default/docs/public-guide'
		]) {
			const event = {
				url: new URL(pathname, 'http://localhost:3000'),
				cookies: { get: () => undefined },
				locals: { user: null, role: null, workspaceSlug: null }
			};
			let resolved = false;
			await handle({
				event: event as never,
				resolve: async () => {
					resolved = true;
					return new Response('ok');
				}
			} as never);
			expect(resolved).toBe(true);
		}
		for (const protectedPath of ['/home', '/_edit/home', '/_tokens', '/_rbac']) {
			const protectedEvent = {
				url: new URL(protectedPath, 'http://localhost:3000'),
				cookies: { get: () => undefined },
				locals: { user: null, role: null, workspaceSlug: null }
			};
			await expect(
				handle({
					event: protectedEvent as never,
					resolve: async () => new Response('ok')
				} as never)
			).rejects.toMatchObject({ status: 303 });
		}
	});

	it('new MCP tools enforce token workspace, visibility, and pageRules policy', async () => {
		expect(MCP_TOOLS.map((tool) => tool.name)).toEqual(
			expect.arrayContaining([
				'search_docs',
				'get_page_by_slug',
				'list_nav_tree',
				'list_api_endpoints'
			])
		);
		expect(AGENT_API_ENDPOINTS.map((endpoint) => endpoint.path)).toEqual(
			expect.arrayContaining([
				'/llms.txt',
				'/llms-full.txt',
				'/skill.md',
				'/w/{workspace}/{path}.md',
				'/_mcp'
			])
		);

		const restrictedUser = await signupNativeUser({
			email: 'docs-restricted@local.kb',
			name: 'Docs Restricted',
			password: 'password123',
			role: 'viewer',
			avatarColor: '#0ea5e9'
		});
		const roleRow = await getPool().query<{ id: string }>(
			`SELECT id FROM roles WHERE slug = 'docs-restricted' LIMIT 1`
		);
		await getPool().query(
			`UPDATE workspace_members SET role_id = $1
			 WHERE user_id = $2 AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`,
			[roleRow.rows[0]!.id, restrictedUser.user.id]
		);
		const issued = await createMcpToken(
			{
				name: 'Docs Restricted Agent',
				workspaceId: 'default',
				scopes: ['mcp:read', 'pages:read'],
				expirationPreset: '1h',
				customExpiresAt: ''
			},
			{ id: restrictedUser.user.id, name: restrictedUser.user.name, role: 'viewer' }
		);
		const auth = await authenticateMcpBearerToken(`Bearer ${issued.plaintextToken}`);
		expect(auth.ok).toBe(true);
		if (!auth.ok) return;
		expect(auth.context.workspaceId).toBe('default');

		const listResponse = await handleMcpRpcMessage(auth.context, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/list'
		});
		const names = (
			(listResponse?.result as { tools: { name: string }[] })?.tools ?? []
		).map((tool) => tool.name);
		for (const name of [
			'search_docs',
			'get_page_by_slug',
			'list_nav_tree',
			'list_api_endpoints'
		]) {
			expect(names).toContain(name);
		}

		const searchResponse = await handleMcpRpcMessage(auth.context, {
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: { name: 'search_docs', arguments: { query: '', limit: 50 } }
		});
		const searchResults = JSON.parse(toolText(searchResponse)) as Array<{ path: string }>;
		const searchPaths = searchResults.map((item) => item.path);
		expect(searchPaths).toContain('docs/public-guide');
		expect(searchPaths).toContain('docs/public-second');
		expect(searchPaths).toContain('docs/workspace-only');
		expect(searchPaths).not.toContain('docs/private-only');
		expect(searchPaths).not.toContain('secret/denied');
		expect(searchPaths).not.toContain('docs/public-other');

		const bySlugResponse = await handleMcpRpcMessage(auth.context, {
			jsonrpc: '2.0',
			id: 3,
			method: 'tools/call',
			params: { name: 'get_page_by_slug', arguments: { slug: 'docs/public-guide' } }
		});
		const bySlug = JSON.parse(toolText(bySlugResponse)) as { path: string; content: string };
		expect(bySlug.path).toBe('docs/public-guide');
		expect(bySlug.content).toContain('PUBLIC_GUIDE_CONTENT');

		// Workspace argument is ignored: token remains bound to its own workspace.
		const workspaceOverride = await handleMcpRpcMessage(auth.context, {
			jsonrpc: '2.0',
			id: 4,
			method: 'tools/call',
			params: {
				name: 'get_page_by_slug',
				arguments: { slug: 'docs/public-guide', workspace: otherWorkspace }
			}
		});
		expect(toolText(workspaceOverride)).toContain('PUBLIC_GUIDE_CONTENT');
		expect(toolText(workspaceOverride)).not.toContain('OTHER_GUIDE_CONTENT');

		for (const blockedSlug of ['docs/private-only', 'secret/denied', 'docs/public-other']) {
			const blocked = await handleMcpRpcMessage(auth.context, {
				jsonrpc: '2.0',
				id: 5,
				method: 'tools/call',
				params: { name: 'get_page_by_slug', arguments: { slug: blockedSlug } }
			});
			expect((blocked?.result as { isError?: boolean })?.isError).toBe(true);
			const text = JSON.stringify(blocked);
			expect(text).not.toContain('PRIVATE_ONLY_CONTENT');
			expect(text).not.toContain('SECRET_DENIED_CONTENT');
			expect(text).not.toContain('OTHER_WORKSPACE_CONTENT');
		}

		const treeResponse = await handleMcpRpcMessage(auth.context, {
			jsonrpc: '2.0',
			id: 6,
			method: 'tools/call',
			params: { name: 'list_nav_tree', arguments: {} }
		});
		const treeText = toolText(treeResponse);
		const tree = JSON.parse(treeText) as Array<{ path: string; children?: unknown[] }>;
		const treePaths = collectNavPaths(tree);
		expect(treePaths).toContain('docs/public-guide');
		expect(treePaths).toContain('docs/workspace-only');
		expect(treePaths).not.toContain('docs/private-only');
		expect(treePaths).not.toContain('secret/denied');
		expect(treePaths).not.toContain('docs/public-other');
		expect(treeText).not.toContain('"pageId"');

		const endpointsResponse = await handleMcpRpcMessage(auth.context, {
			jsonrpc: '2.0',
			id: 7,
			method: 'tools/call',
			params: { name: 'list_api_endpoints', arguments: {} }
		});
		const endpoints = JSON.parse(toolText(endpointsResponse)) as Array<{
			method: string;
			path: string;
		}>;
		expect(endpoints.map((endpoint) => endpoint.path)).toEqual(
			expect.arrayContaining([
				'/llms.txt',
				'/llms-full.txt',
				'/skill.md',
				'/w/{workspace}/{path}.md',
				'/_mcp'
			])
		);
		expect(
			endpoints.some(
				(endpoint) => endpoint.method === 'POST' && endpoint.path === '/_mcp'
			)
		).toBe(true);
	});

	it('UI helpers and components support raw Markdown copy/open and client snippets', async () => {
		expect(buildRawMarkdownUrl('default', 'docs/public-guide')).toBe(
			'/w/default/docs/public-guide.md'
		);
		expect(buildMarkdownDownloadName('docs/public-guide')).toBe('docs-public-guide.md');

		const actionsSource = await readFile(
			path.resolve('src/lib/components/wiki/PageActions.svelte'),
			'utf8'
		);
		expect(actionsSource).toContain('Copy as Markdown');
		expect(actionsSource).toContain('Open raw .md');
		expect(actionsSource).toContain('/w/${encodeURIComponent(page.workspaceSlug)}');
		expect(actionsSource).toContain('navigator.clipboard.writeText(page.content)');

		const snippetsSource = await readFile(
			path.resolve('src/lib/components/mcp/McpConnectSnippets.svelte'),
			'utf8'
		);
		expect(snippetsSource).toContain('MCP_CLIENT_SNIPPETS');
		expect(snippetsSource).toContain('MCP_TOKEN_PLACEHOLDER');
		expect(snippetsSource).toContain('copySnippet');
		expect(snippetsSource).not.toMatch(/wkb_[a-f0-9]{16,}/i);
	});
});
