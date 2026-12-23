/**
 * Seed a self-hosted demo workspace from the Markdown docs tree.
 *
 * Imports every Markdown file under `--dir` (default `docs/`) into a workspace
 * (default `demo`) through the regular page services, publishes the imported
 * pages as `visibility=public`, imports `docs.json` when present, and can
 * optionally build the Reader/embedding index.
 *
 * Usage:
 *   pnpm demo:seed
 *   pnpm demo:seed --workspace demo --dir docs --reindex
 */
import { readdir, readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PRIVATE_ENV_EXPORTS: Record<string, unknown> = {
	WIKI_ASSETS_DIR: 'data/assets',
	WIKI_SESSION_SECRET: '',
	WIKI_ADMIN_PASSPHRASE: '',
	WIKI_KROKI_URL: 'https://kroki.io',
	DATABASE_URL: '',
	PG_POOL_MAX: 10,
	PG_SSL_MODE: 'disable',
	PGVECTOR_ENABLED: true,
	PUBLIC_SITE_URL: '',
	OPENAPI_ALLOWED_BASE_URLS: '',
	GITHUB_WEBHOOK_SECRET: '',
	GITHUB_SYNC_TOKEN: '',
	GITHUB_API_URL: 'https://api.github.com',
	GITHUB_SYNC_REPOS_JSON: '',
	GITHUB_SYNC_WORKSPACE_SLUG: 'default',
	EMBEDDING_API_URL: '',
	EMBEDDING_API_KEY: '',
	EMBEDDING_MODEL: '',
	EMBEDDING_DIMENSIONS: 1536,
	READER_CHAT_API_URL: '',
	READER_CHAT_API_KEY: '',
	READER_CHAT_MODEL: '',
	READER_MAX_QUESTION_CHARS: 1000,
	READER_RAG_ENABLED: false
};

const PRIVATE_ENV_URL = `data:text/javascript,${encodeURIComponent(
	Object.entries(PRIVATE_ENV_EXPORTS)
		.map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`)
		.join('\n')
)}`;

if (typeof registerHooks === 'function') {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === '$app/env/private') {
				return { url: PRIVATE_ENV_URL, shortCircuit: true };
			}
			if (specifier.endsWith('.js') && context.parentURL?.endsWith('.ts')) {
				try {
					return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
				} catch {
					// Fall back to the original specifier resolution.
				}
			}
			return nextResolve(specifier, context);
		}
	});
}

interface CliArgs {
	workspace: string;
	dir: string;
	manifest: string | null;
	reindex: boolean;
	help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
	const args: CliArgs = {
		workspace: 'demo',
		dir: 'docs',
		manifest: null,
		reindex: false,
		help: false
	};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index]!;
		if (arg === '--help' || arg === '-h') {
			args.help = true;
			continue;
		}
		if (arg === '--reindex') {
			args.reindex = true;
			continue;
		}
		if (arg === '--workspace' || arg === '--dir' || arg === '--manifest') {
			const value = argv[index + 1];
			if (!value) throw new Error(`${arg} requires a value`);
			index += 1;
			if (arg === '--workspace') args.workspace = value;
			else if (arg === '--dir') args.dir = value;
			else args.manifest = value;
			continue;
		}
		throw new Error(`Unknown argument: ${arg}`);
	}
	return args;
}

async function collectMarkdownFiles(root: string): Promise<string[]> {
	const entries = await readdir(root, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
		if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
		const full = path.join(root, entry.name);
		if (entry.isDirectory()) {
			files.push(...(await collectMarkdownFiles(full)));
		} else if (/\.(?:md|mdx)$/i.test(entry.name)) {
			files.push(full);
		}
	}
	return files;
}

function firstHeading(markdown: string): string {
	const match = /^#\s+(.+)$/m.exec(markdown);
	return match?.[1]?.trim() ?? '';
}

function frontmatterTags(frontmatter: Record<string, unknown>): string[] {
	const raw = frontmatter.tags;
	if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string');
	if (typeof raw === 'string') return raw.split(',');
	return [];
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		console.log(
			'Usage: node --experimental-strip-types scripts/seed-demo-docs.ts [--workspace <slug>] [--dir <docs-dir>] [--manifest <docs.json>] [--reindex]\n' +
				'  Imports Markdown docs into a workspace as public pages, imports docs.json, and optionally reindexes embeddings.\n' +
				'  Defaults: --workspace demo --dir docs --manifest <dir>/docs.json'
		);
		return;
	}
	try {
		process.loadEnvFile(path.resolve('.env'));
	} catch {
		// Allow env vars from the caller environment.
	}

	const docsDir = path.resolve(args.dir);
	const manifestPath = args.manifest
		? path.resolve(args.manifest)
		: path.join(docsDir, 'docs.json');

	const bootstrap = await import(
		pathToFileURL(path.resolve('src/lib/server/db/bootstrap.ts')).href
	);
	console.error('[demo:seed] bootstrapping database…');
	await bootstrap.bootstrapDb();
	console.error('[demo:seed] bootstrap complete');

	const workspaceService = await import(
		pathToFileURL(path.resolve('src/lib/server/services/workspace.service.ts')).href
	);
	const workspaceRepo = await import(
		pathToFileURL(path.resolve('src/lib/server/repositories/workspace.repo.ts')).href
	);
	const pageService = await import(
		pathToFileURL(path.resolve('src/lib/server/services/page.service.ts')).href
	);
	const docsManifestService = await import(
		pathToFileURL(path.resolve('src/lib/server/services/docs-manifest.service.ts')).href
	);
	const docsValidation = await import(
		pathToFileURL(path.resolve('src/lib/server/services/docs-validation.service.ts')).href
	);
	const docsManifestDomain = await import(
		pathToFileURL(path.resolve('src/lib/domain/docs/docs-manifest.ts')).href
	);
	const pagePathDomain = await import(
		pathToFileURL(path.resolve('src/lib/domain/page/page-path.ts')).href
	);
	const tenantContext = await import(
		pathToFileURL(path.resolve('src/lib/server/db/tenant-context.ts')).href
	);
	const client = await import(pathToFileURL(path.resolve('src/lib/server/db/client.ts')).href);
	const schema = await import(pathToFileURL(path.resolve('src/lib/server/db/schema.ts')).href);
	const { and, eq } = await import('drizzle-orm');

	let workspace = await workspaceService.getWorkspaceBySlug(args.workspace);
	let workspaceCreated = false;
	if (!workspace) {
		workspace = await workspaceService.createWorkspace({
			slug: args.workspace,
			name: 'Lolobase Demo Docs',
			description: 'Bilingual demo workspace seeded from the Lolobase docs tree',
			icon: '📘',
			homePath: 'index',
			seedStarterPage: false
		});
		workspaceCreated = true;
	}
	const workspaceSlug = workspace.slug;
	const scope = await workspaceRepo.findWorkspaceTenantScopeBySlug(workspaceSlug);
	if (!scope) throw new Error(`Workspace "${workspaceSlug}" has no tenant scope`);

	let manifest: ReturnType<typeof docsManifestDomain.requireDocsManifest> | null = null;
	let manifestRaw: unknown = null;
	try {
		manifestRaw = JSON.parse(await readFile(manifestPath, 'utf8'));
		manifest = docsManifestDomain.requireDocsManifest(manifestRaw);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw new Error(
				`Invalid docs manifest at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`
			);
		}
		manifestRaw = null;
	}

	const files = await collectMarkdownFiles(docsDir);
	const summary = {
		workspace: workspaceSlug,
		workspaceCreated,
		manifest: manifestRaw ? manifestPath : null,
		created: 0,
		updated: 0,
		unchanged: 0,
		excluded: 0,
		skipped: 0,
		published: 0
	};

	await tenantContext.runWithTenantContext(
		{ orgId: scope.organizationId, workspaceId: scope.workspaceId, source: 'default' },
		() =>
			client.withTx(async () => {
				for (const file of files) {
					const relative = path.relative(docsDir, file).replace(/\\/g, '/');
					const pagePath = pagePathDomain.normalizePagePath(
						relative.replace(/\.(?:md|mdx)$/i, '')
					);
					if (
						!pagePath ||
						pagePathDomain.isReservedPath(pagePath) ||
						!pagePathDomain.isValidPagePath(pagePath)
					) {
						summary.skipped += 1;
						continue;
					}
					if (manifest && docsManifestDomain.isManifestPathExcluded(manifest, pagePath)) {
						summary.excluded += 1;
						continue;
					}
					const raw = await readFile(file, 'utf8');
					const parsed = docsValidation.parseMarkdownFrontmatter(relative, raw);
					const title =
						(typeof parsed.frontmatter.title === 'string' &&
							parsed.frontmatter.title.trim()) ||
						firstHeading(parsed.body) ||
						pagePath.split('/').pop() ||
						pagePath;
					const description =
						typeof parsed.frontmatter.description === 'string'
							? parsed.frontmatter.description
							: '';
					const icon =
						typeof parsed.frontmatter.icon === 'string' ? parsed.frontmatter.icon : '';
					const tags = frontmatterTags(parsed.frontmatter);
					const content = parsed.body;
					const existing = await pageService.getPageDetailByPath(pagePath, workspaceSlug);
					if (existing) {
						if (existing.content === content && existing.title === title) {
							summary.unchanged += 1;
						} else {
							await pageService.updatePage(
								{
									currentPath: pagePath,
									path: pagePath,
									title,
									description,
									icon,
									content,
									tags,
									publishState: 'published',
									reason: 'Demo seed'
								},
								workspaceSlug
							);
							summary.updated += 1;
						}
					} else {
						await pageService.createPage(
							{
								path: pagePath,
								title,
								description,
								icon,
								content,
								tags,
								publishState: 'published',
								reason: 'Demo seed'
							},
							workspaceSlug
						);
						summary.created += 1;
					}
					// Demo pages must be readable anonymously: publish them as public.
					// The regular authoring flows default to workspace visibility.
					await client
						.getDb()
						.update(schema.pages)
						.set({ visibility: 'public', status: 'published' })
						.where(
							and(
								eq(schema.pages.workspaceId, scope.workspaceId),
								eq(schema.pages.slug, pagePath)
							)
						);
					summary.published += 1;
				}
				if (manifestRaw) {
					await docsManifestService.importWorkspaceDocsManifest(workspaceSlug, manifestRaw);
				}
			})
	);

	let reindexNote = 'not requested';
	if (args.reindex) {
		try {
			const readerIndex = await import(
				pathToFileURL(path.resolve('src/lib/server/services/reader-index.service.ts')).href
			);
			const report = await tenantContext.runWithTenantContext(
				{ orgId: scope.organizationId, workspaceId: scope.workspaceId, source: 'default' },
				() => readerIndex.reindexWorkspaceDocs(workspaceSlug)
			);
			reindexNote = `${report.pagesIndexed} page(s), ${report.chunksInserted} chunk(s)`;
		} catch (error) {
			reindexNote = `failed: ${error instanceof Error ? error.message : String(error)}`;
		}
	}

	console.log(JSON.stringify({ ...summary, reindex: reindexNote }, null, 2));
	console.log(
		[
			'',
			'Next steps:',
			'  pnpm dev',
			`  Open http://127.0.0.1:5173/w/${workspaceSlug}`,
			`  Search API: http://127.0.0.1:5173/w/${workspaceSlug}/_api/search?q=shiki`,
			`  Public MCP: http://127.0.0.1:5173/w/${workspaceSlug}/mcp`,
			`  Optional embeddings: configure EMBEDDING_API_URL + EMBEDDING_MODEL, then pnpm docs:reindex --workspace ${workspaceSlug}`
		].join('\n')
	);
}

let exitCode = 0;
try {
	await main();
} catch (error) {
	console.error(`demo:seed failed: ${error instanceof Error ? error.message : String(error)}`);
	exitCode = 1;
} finally {
	try {
		const queue = await import(pathToFileURL(path.resolve('src/lib/server/jobs/queue.ts')).href);
		await queue.stopJobQueue({ graceful: false, timeout: 1000 });
	} catch {
		// Ignore queue shutdown errors when no job was enqueued.
	}
	try {
		const client = await import(
			pathToFileURL(path.resolve('src/lib/server/db/client.ts')).href
		);
		await client.closePool();
	} catch {
		// Ignore pool shutdown errors when bootstrap never opened a pool.
	}
}
if (exitCode !== 0) process.exitCode = exitCode;
