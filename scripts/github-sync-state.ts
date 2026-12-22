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
	repo: string;
	branch: string;
	reset: boolean;
	format: 'text' | 'json';
	help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
	const args: CliArgs = {
		repo: '',
		branch: 'main',
		reset: false,
		format: 'text',
		help: false
	};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index]!;
		if (arg === '--help' || arg === '-h') {
			args.help = true;
			continue;
		}
		if (arg === '--reset') {
			args.reset = true;
			continue;
		}
		if (arg === '--repo' || arg === '--branch' || arg === '--format') {
			const value = argv[index + 1];
			if (!value) throw new Error(`${arg} requires a value`);
			index += 1;
			if (arg === '--repo') args.repo = value;
			else if (arg === '--branch') args.branch = value;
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
			'Usage: node --experimental-strip-types scripts/github-sync-state.ts --repo <owner/name> [--branch main] --reset [--format text|json]\n' +
				'  Manual operator action only: clears github sync state/history/delivery claims for the repo+branch.\n' +
				'  Use after reviewing a force-rewind or >fan-out failure, then explicitly re-deliver/sync the desired commit.\n' +
				'  Webhooks intentionally reject already-synced SHAs and unverifiable/force rewinds by default.'
		);
		return;
	}
	if (
		!args.repo ||
		args.repo.split('/').length !== 2 ||
		!args.repo
			.split('/')
			.every(
				(segment) =>
					Boolean(segment) &&
					segment !== '.' &&
					segment !== '..' &&
					/^[A-Za-z0-9_.-]+$/.test(segment)
			)
	) {
		throw new Error('--repo is required and must be owner/name');
	}
	if (!args.reset) {
		throw new Error('--reset is required to explicitly confirm this manual operator action');
	}
	try {
		process.loadEnvFile(path.resolve('.env'));
	} catch {
		// Allow env vars from the caller environment.
	}
	const repoModule = await import(
		pathToFileURL(path.resolve('src/lib/server/repositories/github-sync.repo.ts')).href
	);
	const report = await repoModule.resetGitHubSyncState(args.repo, args.branch);
	if (args.format === 'json') {
		console.log(JSON.stringify({ repo: args.repo, branch: args.branch, ...report }, null, 2));
	} else {
		console.log(
			`Reset GitHub sync state for ${args.repo}@${args.branch}: ` +
				`${report.stateDeleted} state, ${report.historyDeleted} history, ${report.deliveriesDeleted} delivery rows removed.`
		);
	}
}

let exitCode = 0;
try {
	await main();
} catch (error) {
	console.error(
		`github:sync-reset failed: ${error instanceof Error ? error.message : String(error)}`
	);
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
