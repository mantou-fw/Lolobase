import { defineEnvVars } from '@sveltejs/kit/env';

const optionalString = (fallback: string) => (value: string | undefined) => {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : fallback;
};

const optionalPositiveInt = (fallback: number) => (value: string | undefined) => {
	const parsed = Number.parseInt(value?.trim() ?? '', 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const optionalBoolean = (fallback: boolean) => (value: string | undefined) => {
	const normalized = value?.trim().toLowerCase();
	if (!normalized) return fallback;
	if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
	if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
	return fallback;
};

const PG_SSL_MODES = ['disable', 'prefer', 'require', 'verify-full'] as const;
const optionalPgSslMode = (fallback: (typeof PG_SSL_MODES)[number]) => (value: string | undefined) => {
	const normalized = value?.trim().toLowerCase();
	return PG_SSL_MODES.includes(normalized as (typeof PG_SSL_MODES)[number])
		? (normalized as (typeof PG_SSL_MODES)[number])
		: fallback;
};

export const variables = defineEnvVars({
	WIKI_ASSETS_DIR: {
		public: false,
		schema: optionalString('data/assets'),
		description: 'Local directory where uploaded assets are stored'
	},
	WIKI_SESSION_SECRET: {
		public: false,
		schema: optionalString(''),
		description: 'Server-only HMAC secret for signing local session cookies'
	},
	WIKI_ADMIN_PASSPHRASE: {
		public: false,
		schema: optionalString(''),
		description: 'Optional local edit passphrase (leave empty for frictionless single-user mode)'
	},
	WIKI_KROKI_URL: {
		public: false,
		schema: optionalString('https://kroki.io'),
		description: 'Server-only Kroki / PlantUML rendering endpoint URL'
	},
	DATABASE_URL: {
		public: false,
		schema: optionalString(''),
		description: 'PostgreSQL connection string used by the Drizzle/pg data layer (required in production)'
	},
	PG_POOL_MAX: {
		public: false,
		schema: optionalPositiveInt(10),
		description: 'Maximum number of connections in the PostgreSQL pool'
	},
	PG_SSL_MODE: {
		public: false,
		schema: optionalPgSslMode('disable'),
		description: 'PostgreSQL TLS mode: disable | prefer | require | verify-full'
	},
	PGVECTOR_ENABLED: {
		public: false,
		schema: optionalBoolean(true),
		description: 'Whether pgvector embeddings/indexes are enabled (default: true)'
	},
	PUBLIC_SITE_URL: {
		public: false,
		schema: optionalString(''),
		description: 'Public origin used for sitemap, canonical URLs, OpenGraph and Twitter metadata'
	},
	OPENAPI_ALLOWED_BASE_URLS: {
		public: false,
		schema: optionalString(''),
		description: 'Comma-separated allowlist of base URLs permitted for optional OpenAPI Try-it-out server-side proxy'
	},
	GITHUB_WEBHOOK_SECRET: {
		public: false,
		schema: optionalString(''),
		description: 'GitHub webhook HMAC-SHA256 secret (fail closed when empty)'
	},
	GITHUB_SYNC_TOKEN: {
		public: false,
		schema: optionalString(''),
		description: 'Optional GitHub API token for private repository contents reads'
	},
	GITHUB_API_URL: {
		public: false,
		schema: optionalString('https://api.github.com'),
		description: 'GitHub API base URL (override for tests or GitHub Enterprise)'
	},
	GITHUB_SYNC_REPOS_JSON: {
		public: false,
		schema: optionalString(''),
		description: 'JSON mapping of GitHub full_name to workspace sync config'
	},
	GITHUB_SYNC_WORKSPACE_SLUG: {
		public: false,
		schema: optionalString('default'),
		description: 'Default workspace slug for GitHub sync when a repository mapping omits workspaceSlug'
	},
	EMBEDDING_API_URL: {
		public: false,
		schema: optionalString(''),
		description: 'OpenAI-compatible embeddings endpoint URL (empty disables Reader indexing/ask)'
	},
	EMBEDDING_API_KEY: {
		public: false,
		schema: optionalString(''),
		description: 'Optional bearer key for the embeddings endpoint (local servers may omit)'
	},
	EMBEDDING_MODEL: {
		public: false,
		schema: optionalString(''),
		description: 'Embedding model name used by the OpenAI-compatible embeddings endpoint'
	},
	EMBEDDING_DIMENSIONS: {
		public: false,
		schema: optionalPositiveInt(1536),
		description: 'Embedding vector dimensions (must match doc_chunks.embedding: 1536)'
	},
	READER_CHAT_API_URL: {
		public: false,
		schema: optionalString(''),
		description: 'OpenAI-compatible chat completions endpoint URL for the Reader Assistant'
	},
	READER_CHAT_API_KEY: {
		public: false,
		schema: optionalString(''),
		description: 'Optional bearer key for the Reader Assistant chat endpoint'
	},
	READER_CHAT_MODEL: {
		public: false,
		schema: optionalString(''),
		description: 'Chat model name used by the Reader Assistant'
	},
	READER_MAX_QUESTION_CHARS: {
		public: false,
		schema: optionalPositiveInt(1000),
		description: 'Maximum Reader Assistant / handoff question length in characters'
	},
	READER_RAG_ENABLED: {
		public: false,
		schema: optionalBoolean(false),
		description: 'Enable the public Reader Assistant (requires both embedding and chat providers)'
	}
});
