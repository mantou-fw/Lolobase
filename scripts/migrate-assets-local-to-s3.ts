#!/usr/bin/env node
/**
 * Migrate local-driver assets to S3-compatible ObjectStore storage.
 *
 * For each asset row (per organization under RLS): read local file, verify
 * SHA-256, upload to the formal key `org/{orgId}/ws/{wsId}/{assetId}`, verify
 * remote HEAD, then flip `driver='s3'` and keep local copies until verified.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Pool } from 'pg';

interface CliOptions {
	databaseUrl?: string;
	localDir?: string;
	dryRun: boolean;
	limit: number;
	help: boolean;
	bucket?: string;
	endpoint?: string;
	region?: string;
	accessKeyId?: string;
	secretAccessKey?: string;
	forcePathStyle?: boolean;
}

function parseArgs(argv: string[]): CliOptions {
	const options: CliOptions = { dryRun: false, limit: 100_000, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index]!;
		if (arg === '--help' || arg === '-h') {
			options.help = true;
			continue;
		}
		if (arg === '--dry-run') {
			options.dryRun = true;
			continue;
		}
		if (
			arg === '--database-url' ||
			arg === '--local-dir' ||
			arg === '--limit' ||
			arg === '--bucket' ||
			arg === '--endpoint' ||
			arg === '--region' ||
			arg === '--force-path-style'
		) {
			const value = argv[++index];
			if (value === undefined) throw new Error(`${arg} requires a value`);
			if (arg === '--database-url') options.databaseUrl = value;
			else if (arg === '--local-dir') options.localDir = value;
			else if (arg === '--limit') {
				const parsed = Number.parseInt(value, 10);
				if (!Number.isFinite(parsed) || parsed < 1) throw new Error('--limit must be a positive integer');
				options.limit = parsed;
			} else if (arg === '--bucket') options.bucket = value;
			else if (arg === '--endpoint') options.endpoint = value;
			else if (arg === '--region') options.region = value;
			else if (arg === '--force-path-style') options.forcePathStyle = /^(1|true|yes)$/i.test(value);
			continue;
		}
		throw new Error(`Unknown argument: ${arg}`);
	}
	return options;
}

function localFileNameForKey(key: string): string {
	const segments = key.split('/');
	if (!key || segments.some((segment) => !segment || segment === '.' || segment === '..' || /[\\\u0000-\u001f]/.test(segment))) {
		throw new Error(`Invalid local object key: ${key}`);
	}
	return segments.map((segment) => segment.replace(/[^A-Za-z0-9._-]/g, '_')).join('__');
}

function sha256(bytes: Buffer): string {
	return createHash('sha256').update(bytes).digest('hex');
}

export async function migrateAssetsLocalToS3(options: CliOptions): Promise<{
	dryRun: boolean;
	scanned: number;
	migrated: number;
	skipped: number;
	failed: Array<{ assetId: string; reason: string }>;
}> {
	const databaseUrl = options.databaseUrl || process.env.DATABASE_URL || '';
	if (!databaseUrl) throw new Error('DATABASE_URL or --database-url is required');
	const localDir = path.resolve(
		options.localDir || process.env.WIKI_ASSETS_DIR || 'data/assets'
	);
	const bucket = options.bucket || process.env.S3_BUCKET || process.env.ASSET_S3_BUCKET || '';
	const endpoint = options.endpoint || process.env.S3_ENDPOINT || process.env.ASSET_S3_ENDPOINT;
	const region = options.region || process.env.S3_REGION || process.env.AWS_REGION || 'us-east-1';
	const accessKeyId =
		process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || undefined;
	const secretAccessKey =
		process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || undefined;
	const envForcePathStyle =
		/^(1|true|yes)$/i.test(process.env.S3_FORCE_PATH_STYLE ?? '') ||
		Boolean(endpoint && /(localhost|127\.0\.0\.1)/.test(endpoint));
	const forcePathStyle = options.forcePathStyle ?? envForcePathStyle;

	if (!options.dryRun) {
		if (!bucket) throw new Error('S3_BUCKET or --bucket is required');
	}

	const s3 = new S3Client({
		region,
		...(endpoint ? { endpoint } : {}),
		forcePathStyle,
		...(accessKeyId && secretAccessKey
			? { credentials: { accessKeyId, secretAccessKey } }
			: {})
	});

	const pool = new Pool({ connectionString: databaseUrl });
	const report = {
		dryRun: options.dryRun,
		scanned: 0,
		migrated: 0,
		skipped: 0,
		failed: [] as Array<{ assetId: string; reason: string }>
	};
	try {
		const organizations = await pool.query<{ id: string; slug: string }>(
			`SELECT id, slug FROM organizations ORDER BY created_at`
		);
		for (const org of organizations.rows) {
			const client = await pool.connect();
			try {
				await client.query('BEGIN');
				await client.query(`SELECT set_config('app.org_id', $1, true)`, [org.id]);
				const rows = await client.query<{
					id: string;
					workspace_id: string;
					workspace_slug: string;
					stored_name: string;
					object_key: string;
					mime_type: string;
					sha256: string | null;
					status: string;
				}>(
					`SELECT a.id, a.workspace_id, w.slug AS workspace_slug,
					        a.stored_name, a.object_key, a.mime_type, a.sha256, a.status
					 FROM assets a
					 JOIN workspaces w ON w.id = a.workspace_id
					 WHERE a.driver = 'local' AND a.organization_id = $1 AND a.status = 'ready'
					 ORDER BY a.created_at
					 LIMIT $2
					 FOR UPDATE OF a`,
					[org.id, options.limit]
				);
				for (const row of rows.rows) {
					report.scanned += 1;
					try {
						const legacyKey = row.object_key || row.stored_name;
						const localPath = path.join(localDir, localFileNameForKey(legacyKey));
						const fileStat = await stat(localPath).catch(() => null);
						if (!fileStat?.isFile()) {
							report.failed.push({ assetId: row.id, reason: 'Local file not found' });
							continue;
						}
						const bytes = await readFile(localPath);
						const actualSha = sha256(bytes);
						if (row.sha256 && row.sha256 !== actualSha) {
							report.failed.push({ assetId: row.id, reason: 'SHA-256 mismatch' });
							continue;
						}
						const formalKey = `org/${org.id}/ws/${row.workspace_id}/${row.id}`;
						if (options.dryRun) {
							report.migrated += 1;
							continue;
						}
						const putResult = await s3.send(
							new PutObjectCommand({
								Bucket: bucket,
								Key: formalKey,
								Body: bytes,
								ContentType: row.mime_type,
								ContentLength: bytes.byteLength
							})
						);
						const headResult = await s3.send(
							new HeadObjectCommand({ Bucket: bucket, Key: formalKey })
						);
						if (Number(headResult.ContentLength ?? -1) !== bytes.byteLength) {
							report.failed.push({
								assetId: row.id,
								reason: 'Remote object verification failed'
							});
							continue;
						}
						const etag = (putResult.ETag ?? headResult.ETag ?? '').replaceAll('"', '');
						await client.query(
							`UPDATE assets
							 SET driver = 's3', object_key = $1, sha256 = $2, etag = $3,
							     status = 'ready', ready_at = coalesce(ready_at, now())
							 WHERE id = $4 AND workspace_id = $5`,
							[formalKey, actualSha, etag || null, row.id, row.workspace_id]
						);
						report.migrated += 1;
					} catch (error) {
						report.failed.push({
							assetId: row.id,
							reason: error instanceof Error ? error.message : String(error)
						});
					}
				}
				if (options.dryRun) await client.query('ROLLBACK');
				else await client.query('COMMIT');
			} catch (error) {
				await client.query('ROLLBACK').catch(() => undefined);
				throw error;
			} finally {
				client.release();
			}
		}
	} finally {
		await pool.end();
	}
	report.skipped = report.scanned - report.migrated - report.failed.length;
	return report;
}

async function main(): Promise<void> {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		console.log(
			'Usage: node --experimental-strip-types scripts/migrate-assets-local-to-s3.ts [--dry-run] [--database-url <url>] [--local-dir <dir>] [--bucket <bucket>] [--endpoint <url>] [--region <region>] [--force-path-style true] [--limit <n>]'
		);
		return;
	}
	const report = await migrateAssetsLocalToS3(options);
	console.log(JSON.stringify(report, null, 2));
	if (report.failed.length > 0) process.exitCode = 1;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]).endsWith('migrate-assets-local-to-s3.ts');
if (isDirectRun) {
	main().catch((error) => {
		console.error(
			`migrate-assets-local-to-s3 failed: ${error instanceof Error ? error.message : String(error)}`
		);
		process.exitCode = 1;
	});
}
