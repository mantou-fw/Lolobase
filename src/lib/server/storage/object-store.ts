import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
	CopyObjectCommand,
	DeleteObjectCommand,
	GetObjectCommand,
	HeadObjectCommand,
	ListObjectsV2Command,
	PutObjectCommand,
	S3Client
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getServerConfig } from '../config/env.js';

export type ObjectStoreDriver = 'local' | 's3';

export interface ObjectStoreHead {
	size: number;
	etag?: string;
	contentType?: string;
}

export interface ObjectStore {
	readonly driver: ObjectStoreDriver;
	put(
		key: string,
		bytes: Buffer,
		options?: { contentType?: string }
	): Promise<{ etag?: string; size: number }>;
	get(key: string): Promise<Buffer | null>;
	head(key: string): Promise<ObjectStoreHead | null>;
	copy(sourceKey: string, destKey: string, options?: { contentType?: string }): Promise<void>;
	delete(key: string): Promise<void>;
	/** Null means the client should fall back to the server-side upload endpoint. */
	presignPut(
		key: string,
		options: { expiresInSeconds?: number; contentType: string; contentLength: number }
	): Promise<string | null>;
	/** Null means the server should stream the object directly. */
	presignGet(
		key: string,
		options?: {
			expiresInSeconds?: number;
			contentType?: string;
			contentDisposition?: string;
		}
	): Promise<string | null>;
	/** Optional listing used by reconciliation (S3 prefix / local directory). */
	listKeys?(prefix: string): Promise<string[]>;
}

export interface StorageConfig {
	driver: ObjectStoreDriver;
	localDir: string;
	bucket: string;
	region: string;
	endpoint?: string;
	forcePathStyle: boolean;
	accessKeyId?: string;
	secretAccessKey?: string;
	presignPutTtlSeconds: number;
	presignGetTtlSeconds: number;
}

const DEFAULT_PRESIGN_PUT_SECONDS = 300;
const DEFAULT_PRESIGN_GET_SECONDS = 60;

function normalizeDriver(raw: string | undefined): ObjectStoreDriver {
	const value = raw?.trim().toLowerCase();
	return value === 's3' ? 's3' : 'local';
}

function positiveInt(raw: string | undefined, fallback: number): number {
	const parsed = Number.parseInt(raw?.trim() ?? '', 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function truthy(raw: string | undefined, fallback: boolean): boolean {
	const value = raw?.trim().toLowerCase();
	if (!value) return fallback;
	if (['1', 'true', 'yes', 'on'].includes(value)) return true;
	if (['0', 'false', 'no', 'off'].includes(value)) return false;
	return fallback;
}

export function getStorageConfig(): StorageConfig {
	const config = getServerConfig();
	const envDriver = process.env.ASSET_STORAGE_DRIVER?.trim().toLowerCase();
	const bucket = process.env.S3_BUCKET?.trim() || process.env.ASSET_S3_BUCKET?.trim() || '';
	const driver = envDriver ? normalizeDriver(envDriver) : bucket ? 's3' : 'local';
	const endpoint = process.env.S3_ENDPOINT?.trim() || process.env.ASSET_S3_ENDPOINT?.trim() || undefined;
	const forcePathStyleRaw = process.env.S3_FORCE_PATH_STYLE;
	return {
		driver,
		localDir: path.resolve(config.assetsDir),
		bucket,
		region: process.env.S3_REGION?.trim() || process.env.AWS_REGION?.trim() || 'us-east-1',
		endpoint,
		forcePathStyle: truthy(
			forcePathStyleRaw,
			Boolean(endpoint && (endpoint.includes('localhost') || endpoint.includes('127.0.0.1')))
		),
		accessKeyId:
			process.env.S3_ACCESS_KEY_ID?.trim() || process.env.AWS_ACCESS_KEY_ID?.trim() || undefined,
		secretAccessKey:
			process.env.S3_SECRET_ACCESS_KEY?.trim() ||
			process.env.AWS_SECRET_ACCESS_KEY?.trim() ||
			undefined,
		presignPutTtlSeconds: positiveInt(
			process.env.S3_PRESIGN_PUT_TTL_SECONDS ?? process.env.ASSET_PRESIGN_PUT_TTL_SECONDS,
			DEFAULT_PRESIGN_PUT_SECONDS
		),
		presignGetTtlSeconds: positiveInt(
			process.env.S3_PRESIGN_GET_TTL_SECONDS ?? process.env.ASSET_PRESIGN_GET_TTL_SECONDS,
			DEFAULT_PRESIGN_GET_SECONDS
		)
	};
}

export function isS3StorageEnabled(): boolean {
	const config = getStorageConfig();
	return config.driver === 's3' && Boolean(config.bucket);
}

/** Origin(s) to add to CSP when S3/CDN asset delivery is enabled. */
export function getAssetStorageCspOrigins(): string[] {
	const config = getStorageConfig();
	if (config.driver !== 's3' || !config.bucket) return [];
	const origins = new Set<string>();
	if (config.endpoint) {
		try {
			origins.add(new URL(config.endpoint).origin);
		} catch {
			// Ignore invalid endpoint config.
		}
	} else {
		const host = config.forcePathStyle
			? `https://s3.${config.region}.amazonaws.com`
			: `https://${config.bucket}.s3.${config.region}.amazonaws.com`;
		origins.add(host);
	}
	const cdnRaw = process.env.ASSET_CDN_ORIGIN?.trim();
	if (cdnRaw) {
		try {
			const parsed = new URL(cdnRaw);
			if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
				origins.add(parsed.origin);
			}
		} catch {
			// Ignore invalid CDN origin config.
		}
	}
	return [...origins];
}

function assertSafeKey(key: string): string[] {
	if (!key || key.length > 500 || /[\u0000-\u001f\u007f\\]/.test(key)) {
		throw new Error('Invalid object key');
	}
	const segments = key.split('/');
	if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
		throw new Error('Invalid object key');
	}
	return segments;
}

function localFileNameForKey(key: string): string {
	return assertSafeKey(key)
		.map((segment) => segment.replace(/[^A-Za-z0-9._-]/g, '_'))
		.join('__');
}

export function createLocalObjectStore(
	assetsDir: string = getStorageConfig().localDir
): ObjectStore {
	const root = path.resolve(assetsDir);
	const resolvePath = (key: string): string => path.join(root, localFileNameForKey(key));
	return {
		driver: 'local',
		async put(key, bytes, options = {}) {
			const filePath = resolvePath(key);
			await fs.mkdir(root, { recursive: true });
			const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
			await fs.writeFile(tmpPath, bytes);
			await fs.rename(tmpPath, filePath);
			const etag = createHash('sha256').update(bytes).digest('hex');
			return { etag, size: bytes.byteLength };
		},
		async get(key) {
			try {
				return await fs.readFile(resolvePath(key));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
				throw error;
			}
		},
		async head(key) {
			try {
				const stats = await fs.stat(resolvePath(key));
				return {
					size: stats.size,
					etag: `${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}`
				};
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
				throw error;
			}
		},
		async copy(sourceKey, destKey) {
			const bytes = await fs.readFile(resolvePath(sourceKey));
			await fs.mkdir(root, { recursive: true });
			await fs.writeFile(resolvePath(destKey), bytes);
		},
		async delete(key) {
			await fs.rm(resolvePath(key), { force: true });
		},
		async presignPut() {
			return null;
		},
		async presignGet() {
			return null;
		},
		async listKeys(prefix) {
			try {
				const entries = await fs.readdir(root, { withFileTypes: true });
				const keys: string[] = [];
				for (const entry of entries) {
					if (!entry.isFile() || entry.name.endsWith('.tmp')) continue;
					const original = entry.name.replaceAll('__', '/');
					if (original.startsWith(prefix) || entry.name.startsWith(prefix)) {
						keys.push(original);
					}
				}
				return keys;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
				throw error;
			}
		}
	};
}

export function createS3ObjectStore(config: StorageConfig = getStorageConfig()): ObjectStore {
	if (!config.bucket) {
		throw new Error('S3_BUCKET is required when ASSET_STORAGE_DRIVER=s3');
	}
	const bucket = config.bucket;
	const client = new S3Client({
		region: config.region,
		...(config.endpoint ? { endpoint: config.endpoint } : {}),
		forcePathStyle: config.forcePathStyle,
		...(config.accessKeyId && config.secretAccessKey
			? {
					credentials: {
						accessKeyId: config.accessKeyId,
						secretAccessKey: config.secretAccessKey
					}
				}
			: {})
	});
	const encodeCopySource = (key: string): string =>
		`${bucket}/${assertSafeKey(key).map((segment) => encodeURIComponent(segment)).join('/')}`;
	const isNotFound = (error: unknown): boolean => {
		const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
		return (
			candidate?.name === 'NotFound' ||
			candidate?.name === 'NoSuchKey' ||
			candidate?.$metadata?.httpStatusCode === 404
		);
	};
	return {
		driver: 's3',
		async put(key, bytes, options = {}) {
			assertSafeKey(key);
			const response = await client.send(
				new PutObjectCommand({
					Bucket: bucket,
					Key: key,
					Body: bytes,
					...(options.contentType ? { ContentType: options.contentType } : {}),
					ContentLength: bytes.byteLength
				})
			);
			return {
				etag: response.ETag?.replaceAll('"', ''),
				size: bytes.byteLength
			};
		},
		async get(key) {
			assertSafeKey(key);
			try {
				const response = await client.send(
					new GetObjectCommand({ Bucket: bucket, Key: key })
				);
				if (!response.Body) return null;
				const bytes = await response.Body.transformToByteArray();
				return Buffer.from(bytes);
			} catch (error) {
				if (isNotFound(error)) return null;
				throw error;
			}
		},
		async head(key) {
			assertSafeKey(key);
			try {
				const response = await client.send(
					new HeadObjectCommand({ Bucket: bucket, Key: key })
				);
				return {
					size: Number(response.ContentLength ?? 0),
					...(response.ETag ? { etag: response.ETag.replaceAll('"', '') } : {}),
					...(response.ContentType ? { contentType: response.ContentType } : {})
				};
			} catch (error) {
				if (isNotFound(error)) return null;
				throw error;
			}
		},
		async copy(sourceKey, destKey, options = {}) {
			assertSafeKey(sourceKey);
			assertSafeKey(destKey);
			await client.send(
				new CopyObjectCommand({
					Bucket: bucket,
					Key: destKey,
					CopySource: encodeCopySource(sourceKey),
					MetadataDirective: 'REPLACE',
					...(options.contentType ? { ContentType: options.contentType } : {})
				})
			);
		},
		async delete(key) {
			assertSafeKey(key);
			await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
		},
		async presignPut(key, options) {
			assertSafeKey(key);
			const expiresIn = Math.min(
				Math.max(options.expiresInSeconds ?? config.presignPutTtlSeconds, 1),
				3600
			);
			const command = new PutObjectCommand({
				Bucket: bucket,
				Key: key,
				ContentType: options.contentType,
				ContentLength: options.contentLength
			});
			return getSignedUrl(client, command, {
				expiresIn,
				signableHeaders: new Set(['content-type', 'content-length'])
			});
		},
		async presignGet(key, options = {}) {
			assertSafeKey(key);
			// S3 presigned GET only supports a fixed set of response-* overrides
			// (content-type, content-disposition, cache-control, content-language,
			// expires). Arbitrary headers such as Content-Security-Policy cannot be
			// attached to the object response, which is why the app-level 302 also
			// carries `CSP sandbox` and forces an attachment/octet-stream response
			// for non-inline-safe types; the bucket is a separate origin with
			// nosniff. See G2-L-03 in company/QA-GATE2-REPORT.md.
			const expiresIn = Math.min(
				Math.max(options.expiresInSeconds ?? config.presignGetTtlSeconds, 1),
				3600
			);
			return getSignedUrl(
				client,
				new GetObjectCommand({
					Bucket: bucket,
					Key: key,
					...(options.contentType ? { ResponseContentType: options.contentType } : {}),
					...(options.contentDisposition
						? { ResponseContentDisposition: options.contentDisposition }
						: {}),
					ResponseCacheControl: 'private, no-store'
				}),
				{ expiresIn }
			);
		},
		async listKeys(prefix) {
			const keys: string[] = [];
			let continuationToken: string | undefined;
			do {
				const response = await client.send(
					new ListObjectsV2Command({
						Bucket: bucket,
						Prefix: prefix,
						...(continuationToken ? { ContinuationToken: continuationToken } : {})
					})
				);
				for (const item of response.Contents ?? []) {
					if (item.Key) keys.push(item.Key);
				}
				continuationToken = response.IsTruncated
					? response.NextContinuationToken
					: undefined;
			} while (continuationToken);
			return keys;
		}
	};
}

const GLOBAL_STORE_KEY = '__lolobaseObjectStore' as const;

function getStoreState(): { store: ObjectStore | null; override: ObjectStore | null } {
	const store = globalThis as Record<string, unknown>;
	if (!store[GLOBAL_STORE_KEY]) {
		store[GLOBAL_STORE_KEY] = { store: null, override: null };
	}
	return store[GLOBAL_STORE_KEY] as { store: ObjectStore | null; override: ObjectStore | null };
}

export function getObjectStore(): ObjectStore {
	const state = getStoreState();
	if (state.override) return state.override;
	if (!state.store) {
		const config = getStorageConfig();
		state.store =
			config.driver === 's3' && config.bucket
				? createS3ObjectStore(config)
				: createLocalObjectStore(config.localDir);
	}
	return state.store;
}

/** Test hook: inject a fake ObjectStore (pass null to clear). */
export function setObjectStoreForTests(store: ObjectStore | null): void {
	getStoreState().override = store;
}

export function resetObjectStoreForTests(): void {
	const state = getStoreState();
	state.store = null;
	state.override = null;
}

export function formalAssetKey(input: {
	orgId: string;
	workspaceId: string;
	assetId: string;
}): string {
	return `org/${input.orgId}/ws/${input.workspaceId}/${input.assetId}`;
}

export function temporaryAssetKey(input: {
	orgId: string;
	workspaceId: string;
	assetId: string;
}): string {
	return `tmp/${input.orgId}/${input.workspaceId}/${input.assetId}`;
}
