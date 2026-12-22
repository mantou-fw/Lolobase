import { createNodeEngines } from '@surrealdb/node';
import fs from 'node:fs';
import path from 'node:path';
import { Surreal } from 'surrealdb';
import { getServerConfig } from '../../config/env.js';

interface DbSingletonState {
	client: Surreal | null;
	connectPromise: Promise<Surreal> | null;
	url: string | null;
	bootstrapped: boolean;
}

const GLOBAL_DB_KEY = '__wikiSurrealSingleton' as const;

function getSingletonState(): DbSingletonState {
	const store = globalThis as Record<string, unknown>;
	if (!store[GLOBAL_DB_KEY]) {
		store[GLOBAL_DB_KEY] = {
			client: null,
			connectPromise: null,
			url: null,
			bootstrapped: false
		} satisfies DbSingletonState;
	}
	return store[GLOBAL_DB_KEY] as DbSingletonState;
}

function ensureStorageParentDir(dbUrl: string): void {
	if (!dbUrl.startsWith('surrealkv://')) return;
	const targetDir = dbUrl.slice('surrealkv://'.length);
	const parentDir = path.dirname(targetDir);
	fs.mkdirSync(parentDir, { recursive: true });
}

async function openConnection(url: string, namespace: string, database: string): Promise<Surreal> {
	ensureStorageParentDir(url);
	const client = new Surreal({ engines: createNodeEngines() });
	await client.connect(url);
	await client.use({ namespace, database });
	return client;
}

export async function getRawDb(): Promise<Surreal> {
	const state = getSingletonState();
	if (state.client) return state.client;

	if (!state.connectPromise) {
		const config = getServerConfig();
		state.url = config.dbUrl;
		state.connectPromise = openConnection(config.dbUrl, config.dbNamespace, config.dbDatabase)
			.then((client) => {
				state.client = client;
				return client;
			})
			.catch((error) => {
				state.connectPromise = null;
				throw error;
			});
	}

	return state.connectPromise;
}

export function isDbBootstrapped(): boolean {
	return getSingletonState().bootstrapped;
}

export function markDbBootstrapped(value: boolean): void {
	getSingletonState().bootstrapped = value;
}

export async function runQuery<T extends unknown[] = unknown[]>(
	db: Surreal,
	surql: string,
	vars?: Record<string, unknown>
): Promise<T> {
	const result = await db.query(surql, vars).collect();
	return result as T;
}

export async function closeDb(): Promise<void> {
	const state = getSingletonState();
	const client = state.client;
	state.client = null;
	state.connectPromise = null;
	state.url = null;
	state.bootstrapped = false;
	if (client) {
		await client.close();
	}
}
