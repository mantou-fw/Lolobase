import path from 'node:path';
import { registerHooks } from 'node:module';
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
	pagePaths: string[];
	format: 'text' | 'json';
	help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
	const args: CliArgs = { workspace: 'default', pagePaths: [], format: 'text', help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index]!;
		if (arg === '--help' || arg === '-h') {
			args.help = true;
			continue;
		}
		if (arg === '--workspace' || arg === '--page' || arg === '--format') {
			const value = argv[index + 1];
			if (!value) throw new Error(`${arg} requires a value`);
			index += 1;
			if (arg === '--workspace') args.workspace = value;
			else if (arg === '--page') args.pagePaths.push(value);
			else if (arg === '--format') {
				if (value !== 'text' && value !== 'json') {
					throw new Error('--format must be text or json');
				}
				args.format = value;
			}
			continue;
		}
		throw new Error(`Unknown argument: ${arg}`);
	}
	return args;
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		console.log(
			'Usage: node --experimental-strip-types scripts/reindex-docs.ts [--workspace <slug>] [--page <path> ...] [--format text|json]\n' +
				'  Full reindex by default; pass one or more --page flags for incremental reindex of public pages.\n' +
				'  Requires an OpenAI-compatible EMBEDDING_API_URL + EMBEDDING_MODEL (see .env.example).'
		);
		return;
	}
	try {
		process.loadEnvFile(path.resolve('.env'));
	} catch {
		// Allow env vars from the caller environment.
	}
	const service = await import(
		pathToFileURL(path.resolve('src/lib/server/services/reader-index.service.ts')).href
	);
	const report = await service.reindexWorkspaceDocs(args.workspace, {
		...(args.pagePaths.length > 0 ? { pagePaths: args.pagePaths } : {})
	});
	if (args.format === 'json') {
		console.log(JSON.stringify(report, null, 2));
	} else {
		console.log(
			`Reindexed workspace "${report.workspaceSlug}" (${report.mode}): ` +
				`${report.pagesIndexed} page(s) updated, ${report.pagesSkipped} unchanged, ` +
				`${report.chunksInserted} chunk(s) inserted, ${report.chunksDeleted} removed ` +
				`(total public pages: ${report.pagesTotal}).`
		);
	}
}

let exitCode = 0;
try {
	await main();
} catch (error) {
	const name = error instanceof Error ? error.name : '';
	const code =
		error && typeof error === 'object' && 'code' in error
			? String((error as { code: unknown }).code)
			: '';
	if (name === 'ReaderProviderError' && code === 'disabled') {
		console.error(
			`docs:reindex disabled: ${error instanceof Error ? error.message : 'embedding provider not configured'}`
		);
	} else {
		console.error(`docs:reindex failed: ${error instanceof Error ? error.message : String(error)}`);
	}
	exitCode = 1;
} finally {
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
