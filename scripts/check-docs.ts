import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TS_IMPORT_HOOK = typeof registerHooks === 'function';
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
if (TS_IMPORT_HOOK) {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === '$app/env/private') {
				return { url: PRIVATE_ENV_URL, shortCircuit: true };
			}
			if (
				specifier.endsWith('.js') &&
				context.parentURL?.endsWith('.ts')
			) {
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
	dir: string;
	format: 'text' | 'json';
	docsRoot: string;
	manifestPath: string;
	pagesFile: string;
	strict: boolean;
	help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
	const args: CliArgs = {
		dir: 'docs',
		format: 'text',
		docsRoot: '',
		manifestPath: '',
		pagesFile: '',
		strict: false,
		help: false
	};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index]!;
		if (arg === '--help' || arg === '-h') {
			args.help = true;
			continue;
		}
		if (arg === '--strict') {
			args.strict = true;
			continue;
		}
		if (arg === '--dir' || arg === '--format' || arg === '--docs-root' || arg === '--manifest' || arg === '--pages-file') {
			const value = argv[index + 1];
			if (!value) throw new Error(`${arg} requires a value`);
			index += 1;
			if (arg === '--dir') args.dir = value;
			else if (arg === '--docs-root') args.docsRoot = value;
			else if (arg === '--manifest') args.manifestPath = value;
			else if (arg === '--pages-file') args.pagesFile = value;
			else if (arg === '--format') {
				if (value !== 'text' && value !== 'json') throw new Error('--format must be text or json');
				args.format = value;
			}
			continue;
		}
		throw new Error(`Unknown argument: ${arg}`);
	}
	return args;
}

async function collectFiles(rootDir: string): Promise<string[]> {
	const entries = await readdir(rootDir, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
		const full = path.join(rootDir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
			files.push(...(await collectFiles(full)));
		} else if (/\.(?:md|mdx|json|ya?ml)$/i.test(entry.name)) {
			files.push(full);
		}
	}
	return files;
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		console.log(
			'Usage: node --experimental-strip-types scripts/check-docs.ts --dir <docs-dir> [--format text|json] [--strict] [--docs-root <prefix>] [--manifest <path>] [--pages-file <json-array>]'
		);
		return;
	}
	const docsDir = path.resolve(args.dir);
	if (!existsSync(docsDir)) throw new Error(`Docs directory not found: ${docsDir}`);
	const service = await import(
		pathToFileURL(path.resolve('src/lib/server/services/docs-validation.service.ts')).href
	);
	const absoluteFiles = await collectFiles(docsDir);
	const files = await Promise.all(
		absoluteFiles.map(async (file) => ({
			path: path.relative(docsDir, file).replace(/\\/g, '/'),
			content: await readFile(file, 'utf8')
		}))
	);
	let existingPagePaths: string[] = [];
	if (args.pagesFile) {
		const parsed = JSON.parse(await readFile(path.resolve(args.pagesFile), 'utf8'));
		if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
			throw new Error('--pages-file must contain a JSON array of page paths');
		}
		existingPagePaths = parsed;
	}
	const result = service.validateDocsSet(files, {
		docsRoot: args.docsRoot || undefined,
		manifestPath: args.manifestPath || undefined,
		existingPagePaths
	});
	console.log(service.formatDocsValidationReport(result, args.format));
	if (!result.ok || (args.strict && result.warningCount > 0)) process.exitCode = 1;
}

main().catch((error) => {
	console.error(`docs:check failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});
