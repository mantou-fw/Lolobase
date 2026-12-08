import { defineEnvVars } from '@sveltejs/kit/env';

const optionalString = (fallback: string) => (value: string | undefined) => {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : fallback;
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
	}
});
