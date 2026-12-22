import {
	DATABASE_URL,
	PG_POOL_MAX,
	PG_SSL_MODE,
	PGVECTOR_ENABLED,
	WIKI_ADMIN_PASSPHRASE,
	WIKI_ASSETS_DIR,
	WIKI_DB_DATABASE,
	WIKI_DB_NAMESPACE,
	WIKI_DB_URL,
	WIKI_KROKI_URL,
	WIKI_SESSION_SECRET
} from '$app/env/private';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

export type PgSslMode = 'disable' | 'prefer' | 'require' | 'verify-full';

const DEFAULT_DATABASE_URL = 'postgres://lolobase:lolobase@localhost:5432/lolobase';
const DEFAULT_PG_POOL_MAX = 10;
const PG_SSL_MODES: readonly PgSslMode[] = ['disable', 'prefer', 'require', 'verify-full'];

export interface ServerConfig {
	dbUrl: string;
	dbNamespace: string;
	dbDatabase: string;
	assetsDir: string;
	sessionSecret: string;
	adminPassphrase: string;
	krokiUrl: string;
	databaseUrl: string;
	pgPoolMax: number;
	pgSslMode: PgSslMode;
	pgvectorEnabled: boolean;
}

const FALLBACK_SESSION_SECRET_KEY = '__wikiFallbackSessionSecret' as const;

function getOrCreateFallbackSecret(): string {
	const store = globalThis as Record<string, unknown>;
	if (typeof store[FALLBACK_SESSION_SECRET_KEY] !== 'string') {
		store[FALLBACK_SESSION_SECRET_KEY] = randomBytes(32).toString('hex');
	}
	return store[FALLBACK_SESSION_SECRET_KEY] as string;
}

function resolveDbUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) {
		const absolute = path.resolve(process.cwd(), 'data', 'wiki.surrealkv');
		return `surrealkv://${absolute.replace(/\\/g, '/')}`;
	}
	if (trimmed === 'mem://' || trimmed.startsWith('ws://') || trimmed.startsWith('http')) {
		return trimmed;
	}
	if (trimmed.startsWith('surrealkv://')) {
		const rawPath = trimmed.slice('surrealkv://'.length);
		const absolute = path.resolve(process.cwd(), rawPath);
		return `surrealkv://${absolute.replace(/\\/g, '/')}`;
	}
	return trimmed;
}

function resolveDatabaseUrl(rawUrl: string | undefined): string {
	const trimmed = rawUrl?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_DATABASE_URL;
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

export function getServerConfig(): ServerConfig {
	const rawDbUrl = process.env.WIKI_DB_URL?.trim() || WIKI_DB_URL;
	const rawAssetsDir = process.env.WIKI_ASSETS_DIR?.trim() || WIKI_ASSETS_DIR;
	const rawSessionSecret = process.env.WIKI_SESSION_SECRET?.trim() || WIKI_SESSION_SECRET;
	const rawPassphrase = process.env.WIKI_ADMIN_PASSPHRASE?.trim() || WIKI_ADMIN_PASSPHRASE;
	const rawKrokiUrl = process.env.WIKI_KROKI_URL?.trim() || WIKI_KROKI_URL;

	return {
		dbUrl: resolveDbUrl(rawDbUrl),
		dbNamespace: process.env.WIKI_DB_NAMESPACE?.trim() || WIKI_DB_NAMESPACE,
		dbDatabase: process.env.WIKI_DB_DATABASE?.trim() || WIKI_DB_DATABASE,
		assetsDir: path.resolve(process.cwd(), rawAssetsDir),
		sessionSecret: rawSessionSecret || getOrCreateFallbackSecret(),
		adminPassphrase: rawPassphrase,
		krokiUrl: rawKrokiUrl.replace(/\/+$/, ''),
		databaseUrl: resolveDatabaseUrl(process.env.DATABASE_URL?.trim() || DATABASE_URL),
		pgPoolMax: resolvePositiveInt(process.env.PG_POOL_MAX, PG_POOL_MAX ?? DEFAULT_PG_POOL_MAX),
		pgSslMode: resolvePgSslMode(process.env.PG_SSL_MODE, PG_SSL_MODE ?? 'disable'),
		pgvectorEnabled: resolveBoolean(
			process.env.PGVECTOR_ENABLED,
			typeof PGVECTOR_ENABLED === 'boolean' ? PGVECTOR_ENABLED : true
		)
	};
}
