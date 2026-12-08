import {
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

export interface ServerConfig {
	dbUrl: string;
	dbNamespace: string;
	dbDatabase: string;
	assetsDir: string;
	sessionSecret: string;
	adminPassphrase: string;
	krokiUrl: string;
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
		krokiUrl: rawKrokiUrl.replace(/\/+$/, '')
	};
}
