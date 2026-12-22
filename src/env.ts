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
	WIKI_DB_URL: {
		public: false,
		schema: optionalString('surrealkv://./data/wiki.surrealkv'),
		description: 'Embedded local SurrealDB connection string (surrealkv:// or mem://)'
	},
	WIKI_DB_NAMESPACE: {
		public: false,
		schema: optionalString('wiki'),
		description: 'SurrealDB namespace'
	},
	WIKI_DB_DATABASE: {
		public: false,
		schema: optionalString('kb'),
		description: 'SurrealDB database name'
	},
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
		schema: optionalString('postgres://lolobase:lolobase@localhost:5432/lolobase'),
		description: 'PostgreSQL connection string used by the Drizzle/pg data layer'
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
	}
});
