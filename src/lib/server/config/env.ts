import {
	DATABASE_URL,
	PG_POOL_MAX,
	PG_SSL_MODE,
	PGVECTOR_ENABLED,
	WIKI_ADMIN_PASSPHRASE,
	WIKI_ASSETS_DIR,
	WIKI_KROKI_URL,
	WIKI_SESSION_SECRET,
	OPENAPI_ALLOWED_BASE_URLS,
	PUBLIC_SITE_URL,
	GITHUB_WEBHOOK_SECRET,
	GITHUB_SYNC_TOKEN,
	GITHUB_API_URL,
	GITHUB_SYNC_REPOS_JSON,
	GITHUB_SYNC_WORKSPACE_SLUG,
	EMBEDDING_API_URL,
	EMBEDDING_API_KEY,
	EMBEDDING_MODEL,
	EMBEDDING_DIMENSIONS,
	READER_CHAT_API_URL,
	READER_CHAT_API_KEY,
	READER_CHAT_MODEL,
	READER_MAX_QUESTION_CHARS,
	READER_RAG_ENABLED
} from '$app/env/private';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { resolveReaderProviderConfig } from './reader-config.js';

export type PgSslMode = 'disable' | 'prefer' | 'require' | 'verify-full';

const DEFAULT_DATABASE_URL = 'postgres://lolobase:lolobase@localhost:5432/lolobase';
const DEFAULT_PG_POOL_MAX = 10;
const PG_SSL_MODES: readonly PgSslMode[] = ['disable', 'prefer', 'require', 'verify-full'];

export interface ServerConfig {
	assetsDir: string;
	sessionSecret: string;
	adminPassphrase: string;
	krokiUrl: string;
	databaseUrl: string;
	pgPoolMax: number;
	pgSslMode: PgSslMode;
	pgvectorEnabled: boolean;
	publicSiteUrl: string;
	openApiAllowedBaseUrls: string[];
	githubWebhookSecret: string;
	githubSyncToken: string;
	githubApiUrl: string;
	githubSyncReposJson: string;
	githubSyncWorkspaceSlug: string;
	embeddingApiUrl: string;
	embeddingApiKey: string;
	embeddingModel: string;
	embeddingDimensions: number;
	readerChatApiUrl: string;
	readerChatApiKey: string;
	readerChatModel: string;
	readerMaxQuestionChars: number;
	readerRagEnabled: boolean;
}

const FALLBACK_SESSION_SECRET_KEY = '__wikiFallbackSessionSecret' as const;

function getOrCreateFallbackSecret(): string {
	const store = globalThis as Record<string, unknown>;
	if (typeof store[FALLBACK_SESSION_SECRET_KEY] !== 'string') {
		store[FALLBACK_SESSION_SECRET_KEY] = randomBytes(32).toString('hex');
	}
	return store[FALLBACK_SESSION_SECRET_KEY] as string;
}

export function resolveDatabaseUrl(
	rawUrl: string | undefined,
	fallbackUrl: string | undefined = DATABASE_URL,
	nodeEnv: string | undefined = process.env.NODE_ENV
): string {
	const trimmed = rawUrl?.trim() || fallbackUrl?.trim();
	if (trimmed && trimmed.length > 0) return trimmed;
	if (nodeEnv === 'production') {
		throw new Error('DATABASE_URL is required in production; refusing to use an insecure fallback');
	}
	return DEFAULT_DATABASE_URL;
}

function resolvePositiveInt(rawValue: string | undefined, fallback: number): number {
	const trimmed = rawValue?.trim();
	if (!trimmed) return fallback;
	const parsed = Number.parseInt(trimmed, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveBoolean(rawValue: string | undefined, fallback: boolean): boolean {
	const normalized = rawValue?.trim().toLowerCase();
	if (!normalized) return fallback;
	if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
	if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
	return fallback;
}

function resolvePgSslMode(rawValue: string | undefined, fallback: PgSslMode): PgSslMode {
	const normalized = rawValue?.trim().toLowerCase() as PgSslMode | undefined;
	return normalized && PG_SSL_MODES.includes(normalized) ? normalized : fallback;
}

function sanitizeConfiguredOrigin(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return '';
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
		if (!parsed.hostname || parsed.username || parsed.password) return '';
		return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
	} catch {
		return '';
	}
}

function resolvePublicSiteUrl(): string {
	const explicit = process.env.PUBLIC_SITE_URL?.trim() || PUBLIC_SITE_URL?.trim() || '';
	const configured = sanitizeConfiguredOrigin(explicit);
	if (configured) return configured;
	return sanitizeConfiguredOrigin(process.env.ORIGIN?.trim() ?? '');
}

function resolveOpenApiAllowedBaseUrls(): string[] {
	const raw = process.env.OPENAPI_ALLOWED_BASE_URLS?.trim() || OPENAPI_ALLOWED_BASE_URLS?.trim() || '';
	return raw
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => {
			try {
				const parsed = new URL(entry);
				return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
			} catch {
				return false;
			}
		});
}

export function getServerConfig(): ServerConfig {
	const rawAssetsDir = process.env.WIKI_ASSETS_DIR?.trim() || WIKI_ASSETS_DIR;
	const rawSessionSecret = process.env.WIKI_SESSION_SECRET?.trim() || WIKI_SESSION_SECRET;
	const rawPassphrase = process.env.WIKI_ADMIN_PASSPHRASE?.trim() || WIKI_ADMIN_PASSPHRASE;
	const rawKrokiUrl = process.env.WIKI_KROKI_URL?.trim() || WIKI_KROKI_URL;
	const rawGithubApiUrl =
		process.env.GITHUB_API_URL?.trim() || GITHUB_API_URL?.trim() || 'https://api.github.com';
	let githubApiUrl = 'https://api.github.com';
	try {
		const parsed = new URL(rawGithubApiUrl);
		const isLocalTestHost = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(
			parsed.hostname.toLowerCase()
		);
		if (
			parsed.protocol === 'https:' ||
			(parsed.protocol === 'http:' && isLocalTestHost)
		) {
			if (!parsed.username && !parsed.password) {
				githubApiUrl = parsed.toString().replace(/\/+$/, '');
			}
		}
	} catch {
		// Keep the safe default when the override is invalid.
	}
	const githubSyncWorkspaceSlug =
		process.env.GITHUB_SYNC_WORKSPACE_SLUG?.trim() ||
		GITHUB_SYNC_WORKSPACE_SLUG?.trim() ||
		'default';
	const readerConfig = resolveReaderProviderConfig({
		EMBEDDING_API_URL:
			process.env.EMBEDDING_API_URL?.trim() || EMBEDDING_API_URL?.trim() || '',
		EMBEDDING_API_KEY:
			process.env.EMBEDDING_API_KEY?.trim() || EMBEDDING_API_KEY?.trim() || '',
		EMBEDDING_MODEL: process.env.EMBEDDING_MODEL?.trim() || EMBEDDING_MODEL?.trim() || '',
		EMBEDDING_DIMENSIONS:
			process.env.EMBEDDING_DIMENSIONS?.trim() || String(EMBEDDING_DIMENSIONS ?? ''),
		READER_CHAT_API_URL:
			process.env.READER_CHAT_API_URL?.trim() || READER_CHAT_API_URL?.trim() || '',
		READER_CHAT_API_KEY:
			process.env.READER_CHAT_API_KEY?.trim() || READER_CHAT_API_KEY?.trim() || '',
		READER_CHAT_MODEL:
			process.env.READER_CHAT_MODEL?.trim() || READER_CHAT_MODEL?.trim() || '',
		READER_MAX_QUESTION_CHARS:
			process.env.READER_MAX_QUESTION_CHARS?.trim() ||
			String(READER_MAX_QUESTION_CHARS ?? ''),
		READER_RAG_ENABLED:
			process.env.READER_RAG_ENABLED?.trim() ||
			(typeof READER_RAG_ENABLED === 'boolean' ? String(READER_RAG_ENABLED) : READER_RAG_ENABLED) ||
			''
	});

	const configuredPoolMax = resolvePositiveInt(
		process.env.PG_POOL_MAX,
		PG_POOL_MAX ?? DEFAULT_PG_POOL_MAX
	);
	if (configuredPoolMax < 2) {
		throw new Error(
			'PG_POOL_MAX must be at least 2: bootstrap holds a dedicated advisory-lock ' +
				'connection while running migrations/seed on another pooled connection.'
		);
	}

	return {
		assetsDir: path.resolve(process.cwd(), rawAssetsDir),
		sessionSecret: rawSessionSecret || getOrCreateFallbackSecret(),
		adminPassphrase: rawPassphrase,
		krokiUrl: rawKrokiUrl.replace(/\/+$/, ''),
		databaseUrl: resolveDatabaseUrl(process.env.DATABASE_URL?.trim() || DATABASE_URL),
		pgPoolMax: configuredPoolMax,
		pgSslMode: resolvePgSslMode(process.env.PG_SSL_MODE, PG_SSL_MODE ?? 'disable'),
		pgvectorEnabled: resolveBoolean(
			process.env.PGVECTOR_ENABLED,
			typeof PGVECTOR_ENABLED === 'boolean' ? PGVECTOR_ENABLED : true
		),
		publicSiteUrl: resolvePublicSiteUrl(),
		openApiAllowedBaseUrls: resolveOpenApiAllowedBaseUrls(),
		githubWebhookSecret:
			process.env.GITHUB_WEBHOOK_SECRET?.trim() || GITHUB_WEBHOOK_SECRET?.trim() || '',
		githubSyncToken: process.env.GITHUB_SYNC_TOKEN?.trim() || GITHUB_SYNC_TOKEN?.trim() || '',
		githubApiUrl,
		githubSyncReposJson:
			process.env.GITHUB_SYNC_REPOS_JSON?.trim() || GITHUB_SYNC_REPOS_JSON?.trim() || '',
		githubSyncWorkspaceSlug,
		embeddingApiUrl: readerConfig.embeddingApiUrl,
		embeddingApiKey: readerConfig.embeddingApiKey,
		embeddingModel: readerConfig.embeddingModel,
		embeddingDimensions: readerConfig.embeddingDimensions,
		readerChatApiUrl: readerConfig.chatApiUrl,
		readerChatApiKey: readerConfig.chatApiKey,
		readerChatModel: readerConfig.chatModel,
		readerMaxQuestionChars: readerConfig.maxQuestionChars,
		readerRagEnabled: readerConfig.enabled
	};
}
