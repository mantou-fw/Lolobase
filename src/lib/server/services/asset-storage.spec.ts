import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool } from '../db/client.js';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from '../db/test-helpers.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import { insertPendingAsset } from '../repositories/asset.repo.js';
import {
	abortAssetUpload,
	completeAssetUpload,
	getAssetDownload,
	initiateAssetUpload,
	processAssetDeleteJob,
	readAssetBinary,
	reconcileAssets,
	removeAsset,
	uploadLocalAssetBytes
} from './asset.service.js';
import { enqueueJob, resetJobQueueStateForTests, startJobQueue, stopJobQueue } from '../jobs/queue.js';
import {
	createLocalObjectStore,
	createS3ObjectStore,
	formalAssetKey,
	getObjectStore,
	resetObjectStoreForTests,
	setObjectStoreForTests,
	temporaryAssetKey,
	type ObjectStore
} from '../storage/object-store.js';

loadTestEnv();

const PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
]);

class FakeS3ObjectStore implements ObjectStore {
	readonly driver = 's3' as const;
	objects = new Map<string, { bytes: Buffer; contentType?: string }>();
	putCalls: Array<{ key: string; contentType?: string }> = [];
	deleteCalls: string[] = [];
	copyDelayMs = 0;
	activeCopies = 0;
	maxConcurrentCopies = 0;
	async put(key: string, bytes: Buffer, options: { contentType?: string } = {}) {
		this.putCalls.push({ key, contentType: options.contentType });
		this.objects.set(key, { bytes: Buffer.from(bytes), contentType: options.contentType });
		return { etag: createHash('md5').update(bytes).digest('hex'), size: bytes.byteLength };
	}
	async get(key: string) {
		return this.objects.get(key)?.bytes ?? null;
	}
	async head(key: string) {
		const item = this.objects.get(key);
		if (!item) return null;
		return {
			size: item.bytes.byteLength,
			etag: createHash('md5').update(item.bytes).digest('hex'),
			contentType: item.contentType
		};
	}
	async copy(sourceKey: string, destKey: string, options: { contentType?: string } = {}) {
		this.activeCopies += 1;
		this.maxConcurrentCopies = Math.max(this.maxConcurrentCopies, this.activeCopies);
		try {
			if (this.copyDelayMs > 0) {
				await new Promise((resolve) => setTimeout(resolve, this.copyDelayMs));
			}
			const source = this.objects.get(sourceKey);
			if (!source) throw new Error('Source object not found');
			this.objects.set(destKey, {
				bytes: Buffer.from(source.bytes),
				contentType: options.contentType ?? source.contentType
			});
		} finally {
			this.activeCopies -= 1;
		}
	}
	async delete(key: string) {
		this.deleteCalls.push(key);
		this.objects.delete(key);
	}
	async presignPut(key: string, options: { expiresInSeconds?: number; contentType: string; contentLength: number }) {
		return `https://s3.example.test/bucket/${key}?X-Amz-Expires=${options.expiresInSeconds ?? 300}&X-Amz-SignedHeaders=content-length%3Bcontent-type&X-Amz-Checksum=size:${options.contentLength}`;
	}
	presignGetCalls: Array<{
		key: string;
		expiresInSeconds?: number;
		contentType?: string;
		contentDisposition?: string;
	}> = [];
	async presignGet(
		key: string,
		options: {
			expiresInSeconds?: number;
			contentType?: string;
			contentDisposition?: string;
		} = {}
	) {
		this.presignGetCalls.push({ key, ...options });
		const query = new URLSearchParams({
			'X-Amz-Expires': String(options.expiresInSeconds ?? 60),
			'X-Amz-Signature': 'fake',
			...(options.contentType ? { 'response-content-type': options.contentType } : {}),
			...(options.contentDisposition
				? { 'response-content-disposition': options.contentDisposition }
				: {})
		});
		return `https://s3.example.test/bucket/${key}?${query.toString()}`;
	}
	async listKeys(prefix: string) {
		return [...this.objects.keys()].filter((key) => key.startsWith(prefix));
	}
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 10000): Promise<void> {
	const started = Date.now();
	while (!(await predicate())) {
		if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition');
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

describe.skipIf(!hasTestDatabaseUrl())('E17 ObjectStore + two-phase asset lifecycle', () => {
	let tempDir = '';
	let previousAssetsDir: string | undefined;

	beforeAll(async () => {
		await resetTestDatabase();
		await stopJobQueue({ graceful: false });
		resetJobQueueStateForTests();
		resetObjectStoreForTests();
		tempDir = await mkdtemp(path.join(os.tmpdir(), 'lolobase-e17-assets-'));
		previousAssetsDir = process.env.WIKI_ASSETS_DIR;
		process.env.WIKI_ASSETS_DIR = tempDir;
		delete process.env.ASSET_STORAGE_DRIVER;
		delete process.env.S3_BUCKET;
		resetObjectStoreForTests();
	});

	afterAll(async () => {
		await stopJobQueue({ graceful: true, timeout: 3000 });
		resetJobQueueStateForTests();
		setObjectStoreForTests(null);
		resetObjectStoreForTests();
		if (previousAssetsDir === undefined) delete process.env.WIKI_ASSETS_DIR;
		else process.env.WIKI_ASSETS_DIR = previousAssetsDir;
		if (tempDir) await rm(tempDir, { recursive: true, force: true });
		await closeTestDatabase();
	});

	it('implements local ObjectStore put/get/head/copy/delete and preserves legacy asset reads', async () => {
		const store = createLocalObjectStore(tempDir);
		expect(store.driver).toBe('local');
		expect(await store.presignPut('tmp/org/ws/a', { contentType: 'image/png', contentLength: 3 })).toBeNull();
		expect(await store.presignGet('org/org/ws/ws/a')).toBeNull();
		expect(await store.get('org/org/ws/ws/missing')).toBeNull();

		const put = await store.put('org/org/ws/ws/a', Buffer.from('hello'), {
			contentType: 'text/plain'
		});
		expect(put.size).toBe(5);
		expect((await store.head('org/org/ws/ws/a'))?.size).toBe(5);
		await store.copy('org/org/ws/ws/a', 'org/org/ws/ws/b');
		expect((await store.get('org/org/ws/ws/b'))?.toString()).toBe('hello');
		await store.delete('org/org/ws/ws/a');
		expect(await store.get('org/org/ws/ws/a')).toBeNull();
		await store.delete('org/org/ws/ws/missing');
		expect(formalAssetKey({ orgId: 'org/evil', workspaceId: 'ws', assetId: 'asset' })).toBe(
			'org/org/evil/ws/ws/asset'
		);
		await expect(
			createLocalObjectStore(tempDir).put('../escape', Buffer.from('x'))
		).rejects.toThrow(/Invalid object key/);
	});

	it('builds S3 presigned PUT/GET URLs signing content-type/size with private bucket defaults', async () => {
		const store = createS3ObjectStore({
			driver: 's3',
			localDir: tempDir,
			bucket: 'private-bucket',
			region: 'us-east-1',
			endpoint: 'http://127.0.0.1:9000',
			forcePathStyle: true,
			accessKeyId: 'test-access',
			secretAccessKey: 'test-secret',
			presignPutTtlSeconds: 300,
			presignGetTtlSeconds: 60
		});
		const key = 'tmp/00000000-0000-4000-8000-000000000001/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222';
		const putUrl = await store.presignPut(key, {
			contentType: 'image/png',
			contentLength: PNG.byteLength
		});
		expect(putUrl).toBeTruthy();
		expect(putUrl).toContain('127.0.0.1:9000/private-bucket/tmp/');
		expect(putUrl).toContain('X-Amz-Expires=300');
		expect(decodeURIComponent(putUrl!)).toContain('content-length;content-type');
		expect(putUrl).not.toContain('public-read');
		expect(putUrl).not.toContain('org/');
		const getUrl = await store.presignGet(
			'org/00000000-0000-4000-8000-000000000001/ws/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222',
			{
				expiresInSeconds: 60,
				contentType: 'application/octet-stream',
				contentDisposition: 'attachment; filename="notes.txt"'
			}
		);
		expect(getUrl).toContain('X-Amz-Expires=60');
		const decodedGetUrl = decodeURIComponent(getUrl!);
		expect(decodedGetUrl).toContain('response-content-type=application/octet-stream');
		expect(decodedGetUrl).toContain('response-content-disposition=attachment; filename="notes.txt"');
		expect(decodedGetUrl).toContain('response-cache-control=private, no-store');
	});

	it('completes the local two-phase flow idempotently with sniffed MIME, sha256 and sanitization', async () => {
		const initiated = await initiateAssetUpload(
			{
				fileName: 'diagram.png',
				mimeType: 'image/png',
				sizeBytes: PNG.byteLength
			},
			'default'
		);
		expect(initiated.driver).toBe('local');
		expect(initiated.objectKey).toMatch(
			/^tmp\/[0-9a-f-]+\/[0-9a-f-]+\/[0-9a-f-]+$/
		);
		expect(initiated.formalKey).toMatch(
			/^org\/[0-9a-f-]+\/ws\/[0-9a-f-]+\/[0-9a-f-]+$/
		);
		expect(initiated.formalKey).not.toContain('diagram.png');
		expect(initiated.uploadUrl).toBe(`/_api/assets/${initiated.assetId}/upload`);

		const pendingRows = await getPool().query<{ status: string; driver: string; object_key: string }>(
			'SELECT status, driver, object_key FROM assets WHERE id = $1',
			[initiated.assetId]
		);
		expect(pendingRows.rows[0]).toEqual({ status: 'pending', driver: 'local', object_key: '' });

		await expect(completeAssetUpload(initiated.assetId, 'default')).rejects.toThrow(
			/Uploaded object was not found/
		);
		await expect(
			uploadLocalAssetBytes(initiated.assetId, Buffer.from('wrong-size'), 'default')
		).rejects.toThrow(/size does not match/);

		await uploadLocalAssetBytes(initiated.assetId, Buffer.from(PNG), 'default');
		const asset = await completeAssetUpload(initiated.assetId, 'default');
		expect(asset.id).toBe(initiated.assetId);
		expect(asset.fileName).toBe('diagram.png');
		expect(asset.mimeType).toBe('image/png');
		expect(asset.kind).toBe('image');

		const row = await getPool().query<{
			status: string;
			driver: string;
			object_key: string;
			sha256: string;
			ready_at: Date | null;
		}>('SELECT status, driver, object_key, sha256, ready_at FROM assets WHERE id = $1', [
			initiated.assetId
		]);
		expect(row.rows[0]?.status).toBe('ready');
		expect(row.rows[0]?.driver).toBe('local');
		expect(row.rows[0]?.object_key).toBe(initiated.formalKey);
		expect(row.rows[0]?.sha256).toBe(createHash('sha256').update(PNG).digest('hex'));
		expect(row.rows[0]?.ready_at).toBeTruthy();

		const store = getObjectStore();
		expect(await store.head(initiated.objectKey)).toBeNull();
		expect(await store.head(initiated.formalKey)).not.toBeNull();
		expect((await readAssetBinary(initiated.assetId, 'default'))?.bytes.equals(Buffer.from(PNG))).toBe(
			true
		);
		const download = await getAssetDownload(initiated.assetId, 'default');
		expect(download?.kind).toBe('binary');

		// Duplicate complete is idempotent.
		const again = await completeAssetUpload(initiated.assetId, 'default');
		expect(again.id).toBe(asset.id);
	});

	it('rejects SVG/spoofed MIME/size attacks and abort makes pending uploads unreadable', async () => {
		await expect(
			initiateAssetUpload({ fileName: 'evil.svg', mimeType: 'image/svg+xml', sizeBytes: 10 }, 'default')
		).rejects.toThrow(/SVG uploads are not allowed/);

		const svgBytes = Buffer.from(
			'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
		);
		const spoof = await initiateAssetUpload(
			{ fileName: 'spoof.png', mimeType: 'image/png', sizeBytes: svgBytes.byteLength },
			'default'
		);
		await uploadLocalAssetBytes(spoof.assetId, svgBytes, 'default');
		await expect(completeAssetUpload(spoof.assetId, 'default')).rejects.toThrow(
			/SVG uploads are not allowed/
		);
		expect(await readAssetBinary(spoof.assetId, 'default')).toBeNull();
		const spoofRow = await getPool().query<{ status: string }>(
			'SELECT status FROM assets WHERE id = $1',
			[spoof.assetId]
		);
		expect(spoofRow.rows[0]?.status).toBe('pending');

		const mismatch = await initiateAssetUpload(
			{ fileName: 'wrong.jpg', mimeType: 'image/jpeg', sizeBytes: PNG.byteLength },
			'default'
		);
		await uploadLocalAssetBytes(mismatch.assetId, Buffer.from(PNG), 'default');
		await expect(completeAssetUpload(mismatch.assetId, 'default')).rejects.toThrow(
			/does not match/
		);

		const aborted = await initiateAssetUpload(
			{ fileName: 'abort.png', mimeType: 'image/png', sizeBytes: PNG.byteLength },
			'default'
		);
		await uploadLocalAssetBytes(aborted.assetId, Buffer.from(PNG), 'default');
		const abortResult = await abortAssetUpload(aborted.assetId, 'default');
		expect(abortResult).toEqual({ assetId: aborted.assetId, aborted: true });
		await expect(completeAssetUpload(aborted.assetId, 'default')).rejects.toThrow(
			/cannot be completed|from status/
		);
		expect(await readAssetBinary(aborted.assetId, 'default')).toBeNull();
	});

	it('supports S3-style presigned two-phase upload and presigned download redirect via ObjectStore', async () => {
		const fake = new FakeS3ObjectStore();
		setObjectStoreForTests(fake);
		try {
			const bytes = Buffer.from(PNG);
			const initiated = await initiateAssetUpload(
				{ fileName: 's3-diagram.png', mimeType: 'image/png', sizeBytes: bytes.byteLength },
				'default'
			);
			expect(initiated.driver).toBe('s3');
			expect(initiated.uploadUrl).toContain('https://s3.example.test/bucket/tmp/');
			expect(initiated.uploadUrl).toContain('X-Amz-Expires=300');
			expect(initiated.uploadUrl).toContain('X-Amz-SignedHeaders=content-length%3Bcontent-type');
			expect(initiated.uploadUrl).not.toContain('org/');
			// Simulate the browser PUT directly to the presigned tmp URL.
			await fake.put(initiated.objectKey, bytes, { contentType: 'image/png' });
			const asset = await completeAssetUpload(initiated.assetId, 'default');
			expect(asset.id).toBe(initiated.assetId);
			expect(fake.objects.has(initiated.formalKey)).toBe(true);
			expect(fake.objects.has(initiated.objectKey)).toBe(false);
			expect(
				fake.putCalls.some((call) => call.key === initiated.formalKey)
			).toBe(false);

			const download = await getAssetDownload(initiated.assetId, 'default');
			expect(download?.kind).toBe('redirect');
			if (download?.kind === 'redirect') {
				expect(download.url).toContain('X-Amz-Expires=60');
				expect(download.url).toContain(encodeURIComponent(initiated.formalKey).replaceAll('%2F', '/'));
				expect(download.expiresInSeconds).toBe(60);
				// Presigned GET can only carry the fixed response-* overrides;
				// CSP is set on the app 302 because S3 object responses cannot
				// carry arbitrary headers (G2-L-03).
				const presigned = fake.presignGetCalls.at(-1);
				expect(presigned).toMatchObject({
					key: initiated.formalKey,
					contentType: 'image/png',
					contentDisposition: expect.stringContaining('inline; filename="s3-diagram.png"')
				});
				const presignedQuery = new URL(download.url).searchParams;
				expect(presignedQuery.get('response-content-type')).toBe('image/png');
				expect(presignedQuery.get('response-content-disposition')).toContain(
					'inline; filename="s3-diagram.png"'
				);
				// D-20261223-09 item 13: the app response path itself must carry
				// the safe metadata, not just the presigned query overrides.
				expect(download.headers).toMatchObject({
					'Content-Type': 'image/png',
					'X-Content-Type-Options': 'nosniff',
					'Content-Security-Policy': "default-src 'none'; sandbox",
					'Cache-Control': 'private, no-store'
				});
				expect(download.headers['Content-Disposition']).toMatch(/^inline;/);
			}

			// Non-inline-safe content is forced to an attachment/octet-stream
			// even on the presigned object response.
			const textBytes = Buffer.from('plain notes with <b>markup</b>');
			const textInit = await initiateAssetUpload(
				{ fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: textBytes.byteLength },
				'default'
			);
			await fake.put(textInit.objectKey, textBytes, { contentType: 'text/plain' });
			await completeAssetUpload(textInit.assetId, 'default');
			const textDownload = await getAssetDownload(textInit.assetId, 'default');
			expect(textDownload?.kind).toBe('redirect');
			if (textDownload?.kind === 'redirect') {
				const presigned = fake.presignGetCalls.at(-1);
				expect(presigned?.contentType).toBe('application/octet-stream');
				expect(presigned?.contentDisposition).toMatch(/^attachment;/);
				expect(textDownload.headers).toMatchObject({
					'Content-Type': 'application/octet-stream',
					'X-Content-Type-Options': 'nosniff'
				});
				expect(textDownload.headers['Content-Disposition']).toMatch(/^attachment;/);
			}

			// PDF is a non-image MIME type: attachment on the private path even
			// though the public response policy may still inline it.
			const pdfBytes = Buffer.from('%PDF-1.4\n%fake pdf body\n');
			const pdfInit = await initiateAssetUpload(
				{ fileName: 'doc.pdf', mimeType: 'application/pdf', sizeBytes: pdfBytes.byteLength },
				'default'
			);
			await fake.put(pdfInit.objectKey, pdfBytes, { contentType: 'application/pdf' });
			await completeAssetUpload(pdfInit.assetId, 'default');
			const pdfDownload = await getAssetDownload(pdfInit.assetId, 'default');
			expect(pdfDownload?.kind).toBe('redirect');
			if (pdfDownload?.kind === 'redirect') {
				expect(fake.presignGetCalls.at(-1)?.contentType).toBe('application/octet-stream');
				expect(fake.presignGetCalls.at(-1)?.contentDisposition).toMatch(/^attachment;/);
				expect(pdfDownload.headers['Content-Type']).toBe('application/octet-stream');
				expect(pdfDownload.headers['Content-Disposition']).toMatch(/^attachment;/);
			}

			// Cross-workspace reads/completes cannot see the asset.
			expect(await readAssetBinary(initiated.assetId, 'other-workspace')).toBeNull();
		} finally {
			setObjectStoreForTests(null);
		}
	});

	it('serializes concurrent duplicate complete calls for one pending upload (all idempotent)', async () => {
		const fake = new FakeS3ObjectStore();
		fake.copyDelayMs = 40;
		setObjectStoreForTests(fake);
		try {
			const bytes = Buffer.from(PNG);
			const initiated = await initiateAssetUpload(
				{ fileName: 'race.png', mimeType: 'image/png', sizeBytes: bytes.byteLength },
				'default'
			);
			await fake.put(initiated.objectKey, bytes, { contentType: 'image/png' });
			const results = await Promise.all([
				completeAssetUpload(initiated.assetId, 'default'),
				completeAssetUpload(initiated.assetId, 'default'),
				completeAssetUpload(initiated.assetId, 'default')
			]);
			expect(results.map((result) => result.id)).toEqual([
				initiated.assetId,
				initiated.assetId,
				initiated.assetId
			]);
			// The advisory lock lets exactly one caller perform the S3 work; the
			// others observe status='ready' and return without copying.
			expect(fake.maxConcurrentCopies).toBe(1);
			const rows = await getPool().query<{ status: string }>(
				'SELECT status FROM assets WHERE id = $1',
				[initiated.assetId]
			);
			expect(rows.rows).toHaveLength(1);
			expect(rows.rows[0]?.status).toBe('ready');
			expect(fake.objects.has(initiated.formalKey)).toBe(true);
			expect(fake.objects.has(initiated.objectKey)).toBe(false);
		} finally {
			setObjectStoreForTests(null);
		}
	});

	it('deletes assets asynchronously: status deleting -> queued job -> worker removes object before DB row', async () => {
		const fake = new FakeS3ObjectStore();
		setObjectStoreForTests(fake);
		await stopJobQueue({ graceful: false });
		resetJobQueueStateForTests();
		try {
			const initiated = await initiateAssetUpload(
				{ fileName: 'delete-me.png', mimeType: 'image/png', sizeBytes: PNG.byteLength },
				'default'
			);
			await fake.put(initiated.objectKey, Buffer.from(PNG), { contentType: 'image/png' });
			await completeAssetUpload(initiated.assetId, 'default');
			expect(fake.objects.has(initiated.formalKey)).toBe(true);

			// Producer-only mode keeps the job persisted so status='deleting' is observable.
			await startJobQueue({ worker: false });
			const result = await removeAsset(initiated.assetId, 'default');
			expect(result.deletedId).toBe(initiated.assetId);
			const deleting = await getPool().query<{ status: string }>(
				'SELECT status FROM assets WHERE id = $1',
				[initiated.assetId]
			);
			expect(deleting.rows[0]?.status).toBe('deleting');
			expect(fake.objects.has(initiated.formalKey)).toBe(true);

			const producer = await startJobQueue({ worker: false });
			const jobs = await producer.findJobs<{ orgId: string; assetId: string }>('asset.delete', {
				limit: 20
			});
			expect(jobs.some((job) => job.data.orgId === DEFAULT_ORGANIZATION_ID && job.data.assetId === initiated.assetId)).toBe(true);

			await stopJobQueue({ graceful: true });
			resetJobQueueStateForTests();
			await startJobQueue({ worker: true });
			await waitFor(async () => {
				const rows = await getPool().query('SELECT id FROM assets WHERE id = $1', [initiated.assetId]);
				return rows.rows.length === 0;
			});
			expect(fake.objects.has(initiated.formalKey)).toBe(false);

			// Replaying the same job payload (pg-boss redelivery / manual retry)
			// is idempotent: object delete and missing row are both tolerated.
			const replay = {
				orgId: DEFAULT_ORGANIZATION_ID,
				assetId: initiated.assetId,
				objectKey: initiated.formalKey,
				driver: 's3' as const
			};
			await expect(processAssetDeleteJob(replay)).resolves.toBeUndefined();
			await expect(processAssetDeleteJob(replay)).resolves.toBeUndefined();
		} finally {
			setObjectStoreForTests(null);
		}
	});

	it('reconciles expired pending rows/objects, orphan objects, and reports ready rows missing objects', async () => {
		setObjectStoreForTests(null);
		resetObjectStoreForTests();
		process.env.ASSET_STORAGE_DRIVER = 'local';
		process.env.WIKI_ASSETS_DIR = tempDir;
		resetObjectStoreForTests();
		const store = getObjectStore();
		expect(store.driver).toBe('local');

		const pending = await initiateAssetUpload(
			{ fileName: 'expired.png', mimeType: 'image/png', sizeBytes: PNG.byteLength },
			'default'
		);
		await store.put(pending.objectKey, Buffer.from(PNG), { contentType: 'image/png' });
		await getPool().query(
			`UPDATE assets SET created_at = now() - interval '2 hours' WHERE id = $1`,
			[pending.assetId]
		);

		const ready = await initiateAssetUpload(
			{ fileName: 'missing-ready.png', mimeType: 'image/png', sizeBytes: PNG.byteLength },
			'default'
		);
		await uploadLocalAssetBytes(ready.assetId, Buffer.from(PNG), 'default');
		await completeAssetUpload(ready.assetId, 'default');
		await store.delete(ready.formalKey);

		const orphanKey = `org/${DEFAULT_ORGANIZATION_ID}/orphan-object`;
		await store.put(orphanKey, Buffer.from('orphan'));

		const dry = await reconcileAssets({
			orgId: DEFAULT_ORGANIZATION_ID,
			dryRun: true,
			now: new Date(),
			pendingTtlMs: 60_000
		});
		expect(dry.pendingPurged).toBeGreaterThanOrEqual(1);
		expect(dry.orphanObjectsDeleted).toBeGreaterThanOrEqual(1);
		expect(dry.readyMissingObjects).toContain(ready.assetId);
		expect(await store.get(pending.objectKey)).not.toBeNull();
		expect(await store.get(orphanKey)).not.toBeNull();

		const real = await reconcileAssets({
			orgId: DEFAULT_ORGANIZATION_ID,
			now: new Date(),
			pendingTtlMs: 60_000
		});
		expect(real.pendingPurged).toBeGreaterThanOrEqual(1);
		expect(real.orphanObjectsDeleted).toBeGreaterThanOrEqual(1);
		expect(real.readyMissingObjects).toContain(ready.assetId);
		expect(await store.get(pending.objectKey)).toBeNull();
		expect(await store.get(orphanKey)).toBeNull();
		const pendingRows = await getPool().query('SELECT id FROM assets WHERE id = $1', [
			pending.assetId
		]);
		expect(pendingRows.rows).toHaveLength(0);
		const readyRows = await getPool().query<{ status: string }>(
			'SELECT status FROM assets WHERE id = $1',
			[ready.assetId]
		);
		expect(readyRows.rows[0]?.status).toBe('ready');
	});
});
