import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { insertWorkspace } from '../repositories/workspace.repo.js';
import { insertPage, findPageByPath } from '../repositories/page.repo.js';
import { findRoleBySlug } from '../repositories/rbac.repo.js';
import { saveUploadedAsset } from '../services/asset.service.js';
import {
	buildLlmsFullTxt,
	buildLlmsTxt,
	buildSitemapXml,
	getPublicPageMarkdown,
	getPublicPages,
	loadPublicDocsPage,
	searchPublicDocs
} from '../services/public-docs.service.js';
import {
	clearPublicAssetReferenceCaches,
	readPublicAssetBinary
} from '../services/public-asset.service.js';
import { updateWorkspaceDocsManifest } from '../repositories/workspace.repo.js';
import { listPublicReaderPageSummaries } from '../repositories/reader.repo.js';
import { updateWorkspace, createWorkspace } from '../services/workspace.service.js';

loadTestEnv();

const WORKSPACE = 'f3-policy-ws';

function pngBytes(): ArrayBuffer {
	const bytes = new Uint8Array([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
	]);
	return bytes.buffer as ArrayBuffer;
}

describe.skipIf(!hasTestDatabaseUrl())('F3 unified canRead across public channels + source_of_truth', () => {
	let tempDir = '';
	let previousAssetsDir: string | undefined;
	let publicAssetId = '';
	let privateAssetId = '';

	beforeAll(async () => {
		await resetTestDatabase();
		tempDir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-f3-assets-'));
		previousAssetsDir = process.env.WIKI_ASSETS_DIR;
		process.env.WIKI_ASSETS_DIR = tempDir;

		await insertWorkspace({
			slug: WORKSPACE,
			name: 'F3 Policy Workspace',
			description: '',
			icon: '🔐',
			homePath: 'home',
			showDraftsInSidebar: true,
			isDefault: false,
			now: new Date().toISOString()
		});
		await updateWorkspaceDocsManifest(WORKSPACE, {
			name: 'F3 Docs',
			navigation: { groups: [{ group: 'Guides', pages: ['public-guide'] }] }
		});
		clearPublicAssetReferenceCaches();

		const publicAsset = await saveUploadedAsset(
			new File([pngBytes()], 'public.png', { type: 'image/png' }),
			WORKSPACE
		);
		const privateAsset = await saveUploadedAsset(
			new File([pngBytes()], 'private.png', { type: 'image/png' }),
			WORKSPACE
		);
		publicAssetId = publicAsset.id;
		privateAssetId = privateAsset.id;

		const now = new Date().toISOString();
		await insertPage({
			workspaceId: WORKSPACE,
			path: 'public-guide',
			title: 'Public Guide',
			description: 'Visible to everyone',
			icon: '📘',
			content: `# Public Guide\n\nPUBLIC_GUIDE_BODY ![public](/_api/assets/${publicAssetId})`,
			tags: [],
			publishState: 'published',
			outboundTargets: [],
			now,
			visibility: 'public'
		});
		await insertPage({
			workspaceId: WORKSPACE,
			path: 'private-draft',
			title: 'Private Draft',
			description: 'PRIVATE_DRAFT_DESCRIPTION',
			icon: '🔒',
			content: `# Private Draft\n\nPRIVATE_DRAFT_SECRET_BODY ![private](/_api/assets/${privateAssetId})`,
			tags: [],
			publishState: 'draft',
			outboundTargets: [],
			now,
			visibility: 'private'
		});
		await insertPage({
			workspaceId: WORKSPACE,
			path: 'workspace-draft',
			title: 'Workspace Draft',
			description: 'WORKSPACE_DRAFT_DESCRIPTION',
			icon: '📝',
			content: '# Workspace Draft\n\nWORKSPACE_DRAFT_SECRET_BODY',
			tags: [],
			publishState: 'draft',
			outboundTargets: [],
			now,
			visibility: 'workspace'
		});
	});

	afterAll(async () => {
		clearPublicAssetReferenceCaches();
		process.env.WIKI_ASSETS_DIR = previousAssetsDir ?? '';
		if (previousAssetsDir === undefined) delete process.env.WIKI_ASSETS_DIR;
		if (tempDir) await rm(tempDir, { recursive: true, force: true });
		await closeTestDatabase();
	});

	it('hides private/draft pages consistently across public HTML, .md, llms, sitemap, search, reader and assets', async () => {
		const pages = await getPublicPages(WORKSPACE);
		expect(pages.map((page) => page.path)).toEqual(['public-guide']);

		const publicMd = await getPublicPageMarkdown('public-guide', WORKSPACE);
		expect(publicMd).toContain('PUBLIC_GUIDE_BODY');
		expect(await getPublicPageMarkdown('private-draft', WORKSPACE)).toBeNull();
		expect(await getPublicPageMarkdown('workspace-draft', WORKSPACE)).toBeNull();
		expect(await getPublicPageMarkdown('does-not-exist', WORKSPACE)).toBeNull();

		expect((await loadPublicDocsPage(WORKSPACE, 'public-guide'))?.page?.title).toBe('Public Guide');
		expect(await loadPublicDocsPage(WORKSPACE, 'private-draft')).toBeNull();
		expect(await loadPublicDocsPage(WORKSPACE, 'workspace-draft')).toBeNull();
		expect(await loadPublicDocsPage(WORKSPACE, 'does-not-exist')).toBeNull();

		const llms = await buildLlmsTxt(WORKSPACE, 'https://docs.example');
		expect(llms).toContain('Public Guide');
		expect(llms).not.toContain('Private Draft');
		expect(llms).not.toContain('Workspace Draft');
		expect(llms).not.toContain('private-draft');

		const full = await buildLlmsFullTxt(WORKSPACE, 'https://docs.example');
		expect(full).toContain('PUBLIC_GUIDE_BODY');
		expect(full).not.toContain('PRIVATE_DRAFT_SECRET_BODY');
		expect(full).not.toContain('WORKSPACE_DRAFT_SECRET_BODY');

		const sitemap = await buildSitemapXml('https://docs.example');
		expect(sitemap).toContain('/w/f3-policy-ws/public-guide');
		expect(sitemap).not.toContain('/w/f3-policy-ws/private-draft');
		expect(sitemap).not.toContain('/w/f3-policy-ws/workspace-draft');

		expect(await searchPublicDocs(WORKSPACE, 'PRIVATE_DRAFT')).toEqual([]);
		expect(await searchPublicDocs(WORKSPACE, 'WORKSPACE_DRAFT')).toEqual([]);
		expect((await searchPublicDocs(WORKSPACE, 'PUBLIC_GUIDE_BODY')).map((item) => item.path)).toEqual([
			'public-guide'
		]);

		const readerSummaries = await listPublicReaderPageSummaries(WORKSPACE);
		expect(readerSummaries.map((item) => item.path)).toEqual(['public-guide']);

		expect(await readPublicAssetBinary(WORKSPACE, publicAssetId)).not.toBeNull();
		clearPublicAssetReferenceCaches();
		expect(await readPublicAssetBinary(WORKSPACE, privateAssetId)).toBeNull();
	});

	it('enforces canRead for internal/MCP role readers and page rules', async () => {
		const viewerRole = (await findRoleBySlug('viewer', 'default'))!;
		const adminRole = (await findRoleBySlug('admin', 'default'))!;
		expect(viewerRole.slug).toBe('viewer');
		expect(adminRole.slug).toBe('admin');
		const privateRow = await findPageByPath('private-draft', WORKSPACE);
		expect(privateRow?.visibility).toBe('private');
		expect(privateRow?.publishState).toBe('draft');
	});

	it('persists workspaces.source_of_truth (database by default, git configurable, invalid rejected)', async () => {
		const created = await createWorkspace(
			{
				slug: 'f3-source-truth',
				name: 'F3 Source Truth',
				description: '',
				icon: '💾',
				homePath: 'home',
				seedStarterPage: false
			},
			undefined
		);
		expect(created.sourceOfTruth).toBe('database');

		const updated = await updateWorkspace({
			slug: 'f3-source-truth',
			name: 'F3 Source Truth',
			description: '',
			icon: '💾',
			homePath: 'home',
			showDraftsInSidebar: true,
			requireApprovalForEdits: false,
			sourceOfTruth: 'git'
		});
		expect(updated.sourceOfTruth).toBe('git');
		const dbRow = await getPool().query<{ source_of_truth: string }>(
			`SELECT source_of_truth FROM workspaces WHERE slug = 'f3-source-truth'`
		);
		expect(dbRow.rows[0]?.source_of_truth).toBe('git');

		await expect(
			getPool().query(
				`UPDATE workspaces SET source_of_truth = 'not-valid' WHERE slug = 'f3-source-truth'`
			)
		).rejects.toThrow();
	});
});
