import { createHash, randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import type { Pool as PgPool, PoolClient } from 'pg';

const { Pool } = pg;

type JsonRecord = Record<string, unknown>;

export interface MigrationReport {
	inputPath: string | null;
	dryRun: boolean;
	workspaceSlugs: string[];
	mappedIdCount: number;
	tableCounts: Record<string, number>;
	/** Per-workspace counts of records imported from the backup (seed rows excluded). */
	workspaceCounts: Array<{
		workspaceSlug: string;
		counts: Record<string, number>;
	}>;
	pageChecksums: Array<{
		workspaceSlug: string;
		pageId: string;
		slug: string;
		checksum: string;
		sourceChecksum: string;
		targetChecksum: string;
		matches: boolean;
		bytes: number;
	}>;
	checksumMismatches: number;
	brokenLinks: Array<{
		workspaceSlug: string;
		sourcePageId: string;
		sourceSlug: string;
		targetSlug: string;
	}>;
	brokenLinkCount: number;
	orphanPages: Array<{
		workspaceSlug: string;
		pageId: string;
		slug: string;
	}>;
	orphanPageCount: number;
}

export interface MigrateOptions {
	inputPath?: string;
	input?: unknown;
	databaseUrl?: string;
	pool?: PgPool;
	sampleSize?: number;
	reportPath?: string;
	/** Validate and produce the report inside a transaction, then roll it back. */
	dryRun?: boolean;
	/**
	 * Programmatic callers must explicitly opt in to targeting a database whose
	 * name does not contain "test" (CLI requires --allow-non-test-db + --yes).
	 */
	allowNonTestDb?: boolean;
}

const scryptAsync = promisify(scryptCallback) as (
	password: string | Buffer,
	salt: string | Buffer,
	keylen: number
) => Promise<Buffer>;

const KNOWN_TABLES = [
	'approvals',
	'assets',
	'comments',
	'doc_chunks',
	'drawings',
	'folders',
	'kanban_boards',
	'kanban_columns',
	'kanban_tasks',
	'mcp_tokens',
	'notes',
	'page_links',
	'page_tags',
	'page_versions',
	'pages',
	'roles',
	'search_analytics',
	'sessions',
	'settings',
	'tags',
	'users',
	'workspace_members',
	'workspaces'
];

function isRecord(value: unknown): value is JsonRecord {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord {
	return isRecord(value) ? value : {};
}

function asRecords(value: unknown): JsonRecord[] {
	return Array.isArray(value) ? value.filter(isRecord) : [];
}

function field(record: JsonRecord, ...names: string[]): unknown {
	for (const name of names) {
		if (record[name] !== undefined) return record[name];
	}
	return undefined;
}

function asString(value: unknown, fallback = ''): string {
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return fallback;
}

function asNumber(value: unknown, fallback = 0): number {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
		return Number(value);
	}
	return fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'string') {
		const normalized = value.trim().toLowerCase();
		if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
		if (['false', '0', 'no', 'off'].includes(normalized)) return false;
	}
	return fallback;
}

function asStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const unique = new Set<string>();
	for (const item of value) {
		const text = asString(item).trim();
		if (text) unique.add(text);
	}
	return [...unique];
}

function asIso(value: unknown, fallback = new Date().toISOString()): string {
	if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
	if (typeof value === 'string' && value.trim()) {
		const parsed = new Date(value);
		if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
	}
	return fallback;
}

function asNullableIso(value: unknown): string | null {
	if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
	if (typeof value === 'string' && value.trim()) {
		const parsed = new Date(value);
		if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
	}
	return null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidLike(value: unknown): value is string {
	return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** Deterministic RFC-4122 v4-shaped UUID derived from a stable legacy key. */
export function stableUuid(key: string): string {
	const hex = createHash('sha256').update(`lolobase-surreal-to-pg:${key}`).digest('hex');
	const variant = ((parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
	return [
		hex.slice(0, 8),
		hex.slice(8, 12),
		`4${hex.slice(13, 16)}`,
		`${variant}${hex.slice(17, 20)}`,
		hex.slice(20, 32)
	].join('-');
}

const TRANSIENT_KEY_NAMES = new Set([
	'id',
	'_id',
	'createdAt',
	'updatedAt',
	'reviewedAt',
	'lastUsedAt',
	'exportedAt',
	'created_at',
	'updated_at',
	'reviewed_at',
	'last_used_at'
]);

function stableSerialize(value: unknown): string {
	if (value === null || value === undefined) return 'null';
	if (value instanceof Date) return JSON.stringify(value.toISOString());
	if (Array.isArray(value)) return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
	if (isRecord(value)) {
		const keys = Object.keys(value)
			.filter((key) => !TRANSIENT_KEY_NAMES.has(key) && value[key] !== undefined)
			.sort();
		return `{${keys
			.map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`)
			.join(',')}}`;
	}
	return JSON.stringify(value);
}

/** Stable content fingerprint that never includes current or record timestamps. */
function contentFingerprint(record: JsonRecord): string {
	return createHash('sha256').update(stableSerialize(record), 'utf8').digest('hex');
}

function fallbackStableKey(prefix: string, workspaceId: string, record: JsonRecord): string {
	return `${prefix}:${workspaceId}:${contentFingerprint(record)}`;
}

class MigrationValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'MigrationValidationError';
	}
}

async function hashPlainPassword(password: string): Promise<string> {
	const salt = randomBytes(16).toString('hex');
	const derived = await scryptAsync(password, salt, 64);
	return `scrypt$${salt}$${derived.toString('hex')}`;
}

function slugifyTag(tag: string): string {
	return tag
		.normalize('NFC')
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-+|-+$/g, '');
}

function normalizeChecklist(raw: unknown): JsonRecord[] {
	const items = Array.isArray(raw) ? raw : [];
	return items.filter(isRecord).map((item, index) => ({
		id: asString(field(item, 'id'), String(index)),
		text: asString(field(item, 'text'), ''),
		done: asBoolean(field(item, 'done'), false)
	}));
}

function normalizeCanvasData(record: JsonRecord): JsonRecord {
	const canvas = field(record, 'canvasData', 'canvas_data');
	if (isRecord(canvas)) return canvas;
	const sceneJson = asString(field(record, 'sceneJson', 'scene_json'));
	if (sceneJson.trim()) {
		try {
			const parsed = JSON.parse(sceneJson);
			if (isRecord(parsed)) return parsed;
		} catch {
			// Fall through to empty scene object.
		}
	}
	return {};
}

function normalizeBackup(raw: unknown): JsonRecord {
	const root = asRecord(raw);
	// Some exports may nest the payload under `backup` or `data`.
	const nested = asRecord(field(root, 'backup'));
	return Object.keys(root).length === 0 ? nested : root;
}

export async function migrateSurrealToPg(options: MigrateOptions): Promise<MigrationReport> {
	if (!options.inputPath && options.input === undefined) {
		throw new Error('An input backup JSON file or input object is required');
	}
	const rawInput =
		options.input !== undefined
			? options.input
			: JSON.parse(await readFile(options.inputPath!, 'utf8'));
	const backup = normalizeBackup(rawInput);

	let databaseUrl = options.databaseUrl?.trim() ?? process.env.DATABASE_URL?.trim();
	if (!databaseUrl && !options.pool) {
		throw new Error('DATABASE_URL is required (pass --database-url or set DATABASE_URL)');
	}

	if (databaseUrl && !options.allowNonTestDb) {
		const targetName = databaseNameFromUrl(databaseUrl);
		if (!/test/i.test(targetName)) {
			throw new Error(
				`Refusing to migrate into non-test database "${targetName || '(unknown)'}" via programmatic API; ` +
					`use a database whose name contains "test" or explicitly set allowNonTestDb: true.`
			);
		}
	}

	const ownsPool = !options.pool;
	const pool = options.pool ?? new Pool({ connectionString: databaseUrl });
	const client = await pool.connect();
	// Tenant-scoped tables enforce PostgreSQL RLS; bind the single-tenant target
	// organization for this migration session (fixed default org id from 0010).
	await client.query(
		"SELECT set_config('app.org_id', '00000000-0000-4000-8000-000000000001', false)"
	);
	await client.query("SELECT set_config('app.migration', 'on', false)");
	// Workspace-scoped legacy ids are namespaced by workspace slug; global ids
	// (workspaces/roles/users) live in a separate map so two workspaces can reuse
	// the same legacy page/task/note ids without colliding.
	const idMap = new Map<string, string>();
	const globalIdMap = new Map<string, string>();
	const workspaceIdBySlug = new Map<string, string>();
	const workspaceSlugById = new Map<string, string>();
	const roleIdBySlug = new Map<string, string>();
	const pageIdByWorkspaceSlug = new Map<string, string>();
	const pageSlugByOldId = new Map<
		string,
		{ workspaceSlug: string; slug: string; pageId: string }
	>();
	const pageSlugByPageId = new Map<
		string,
		{ workspaceSlug: string; slug: string; pageId: string }
	>();
	const processedWorkspaceSlugs = new Set<string>();
	const legacyWorkspaceSlug = asString(
		field(backup, 'workspaceSlug', 'workspace_slug'),
		'default'
	);
	const importedCountsByWorkspace = new Map<string, Record<string, number>>();
	const importedTagKeys = new Set<string>();
	const sourcePageContents = new Map<
		string,
		{ workspaceSlug: string; pageId: string; slug: string; content: string }
	>();

	const scopeKey = (workspaceSlug: string, legacyId: string): string =>
		`${workspaceSlug}\u0000${legacyId}`;

	const remember = (workspaceSlug: string, key: string | undefined, id: string): void => {
		if (!key) return;
		idMap.set(scopeKey(workspaceSlug, key), id);
	};

	const rememberGlobal = (key: string | undefined, id: string): void => {
		if (key) globalIdMap.set(key, id);
	};

	const incrementImport = (workspaceSlug: string, table: string, count = 1): void => {
		const bucket = importedCountsByWorkspace.get(workspaceSlug) ?? {};
		bucket[table] = (bucket[table] ?? 0) + count;
		importedCountsByWorkspace.set(workspaceSlug, bucket);
	};

	const resolveRef = (...refs: unknown[]): string | null => {
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const mapped = globalIdMap.get(ref) ?? idMap.get(ref);
			if (mapped) return mapped;
			if (isUuidLike(ref)) return ref;
		}
		return null;
	};

	const resolveScopedRef = (workspaceSlug: string, ...refs: unknown[]): string | null => {
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const mapped = idMap.get(scopeKey(workspaceSlug, ref));
			if (mapped) return mapped;
			if (isUuidLike(ref)) return ref;
		}
		return null;
	};

	const registerPageMeta = (
		workspaceSlug: string,
		slug: string,
		pageId: string,
		oldId?: string
	): { workspaceSlug: string; slug: string; pageId: string } => {
		const meta = { workspaceSlug, slug, pageId };
		pageSlugByPageId.set(pageId, meta);
		if (oldId) pageSlugByOldId.set(scopeKey(workspaceSlug, oldId), meta);
		return meta;
	};

	const findAnyPageMetaByOldId = (
		oldId: string,
		label: string
	): { workspaceSlug: string; slug: string; pageId: string } | null => {
		const matches: Array<{ workspaceSlug: string; slug: string; pageId: string }> = [];
		for (const [key, meta] of pageSlugByOldId.entries()) {
			if (key.endsWith(`\u0000${oldId}`)) matches.push(meta);
		}
		if (matches.length > 1) {
			throw new MigrationValidationError(
				`${label} references legacy page id "${oldId}" which exists in multiple workspaces; provide workspaceId`
			);
		}
		return matches[0] ?? null;
	};

	const findWorkspaceIdBySlug = async (slug: string): Promise<string | null> => {
		const cached = workspaceIdBySlug.get(slug);
		if (cached) return cached;
		const row = await client.query<{ id: string }>(
			'SELECT id FROM workspaces WHERE slug = $1 LIMIT 1',
			[slug]
		);
		const id = row.rows[0]?.id ?? null;
		if (id) {
			workspaceIdBySlug.set(slug, id);
			workspaceSlugById.set(id, slug);
		}
		return id;
	};

	const findWorkspaceRef = async (...refs: unknown[]): Promise<string | null> => {
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const mapped = globalIdMap.get(ref);
			if (mapped) {
				const slug = workspaceSlugById.get(mapped);
				if (slug) processedWorkspaceSlugs.add(slug);
				return mapped;
			}
			const bySlug = await findWorkspaceIdBySlug(ref);
			if (bySlug) {
				processedWorkspaceSlugs.add(ref);
				return bySlug;
			}
			if (isUuidLike(ref)) {
				const row = await client.query<{ id: string; slug: string }>(
					'SELECT id, slug FROM workspaces WHERE id = $1 LIMIT 1',
					[ref]
				);
				if (row.rows[0]) {
					workspaceIdBySlug.set(row.rows[0].slug, row.rows[0].id);
					workspaceSlugById.set(row.rows[0].id, row.rows[0].slug);
					processedWorkspaceSlugs.add(row.rows[0].slug);
					return row.rows[0].id;
				}
			}
		}
		return null;
	};

	const resolvePageInWorkspace = async (
		workspaceSlug: string,
		workspaceId: string,
		ref: unknown,
		label: string
	): Promise<{ pageId: string; meta: { workspaceSlug: string; slug: string; pageId: string } } | null> => {
		if (typeof ref !== 'string' || !ref.trim()) return null;
		const scoped = pageSlugByOldId.get(scopeKey(workspaceSlug, ref));
		if (scoped) return { pageId: scoped.pageId, meta: scoped };
		if (pageSlugByPageId.has(ref)) {
			const meta = pageSlugByPageId.get(ref)!;
			if (meta.workspaceSlug !== workspaceSlug) {
				throw new MigrationValidationError(
					`${label} workspace "${workspaceSlug}" does not match referenced page workspace "${meta.workspaceSlug}"`
				);
			}
			return { pageId: meta.pageId, meta };
		}
		if (typeof ref === 'string' && !isUuidLike(ref)) {
			for (const [key, meta] of pageSlugByOldId.entries()) {
				if (key.endsWith(`\u0000${ref}`) && meta.workspaceSlug !== workspaceSlug) {
					throw new MigrationValidationError(
						`${label} workspace "${workspaceSlug}" does not match referenced page workspace "${meta.workspaceSlug}"`
					);
				}
			}
		}
		if (isUuidLike(ref)) {
			const row = await client.query<{
				id: string;
				slug: string;
				workspace_id: string;
				workspace_slug: string;
			}>(
				`SELECT p.id, p.slug, p.workspace_id, w.slug AS workspace_slug
				 FROM pages p JOIN workspaces w ON w.id = p.workspace_id
				 WHERE p.id = $1 LIMIT 1`,
				[ref]
			);
			const found = row.rows[0];
			if (!found) return null;
			if (found.workspace_id !== workspaceId) {
				throw new MigrationValidationError(
					`${label} workspace "${workspaceSlug}" does not match referenced page workspace "${found.workspace_slug}"`
				);
			}
			const meta = registerPageMeta(found.workspace_slug, found.slug, found.id);
			return { pageId: found.id, meta };
		}
		const otherWorkspaces: string[] = [];
		for (const meta of pageSlugByPageId.values()) {
			if (meta.slug === ref && !otherWorkspaces.includes(meta.workspaceSlug)) {
				otherWorkspaces.push(meta.workspaceSlug);
			}
		}
		if (!otherWorkspaces.includes(workspaceSlug)) {
			for (const [key, id] of idMap.entries()) {
				if (key.endsWith(`\u0000${ref}`) && id === pageSlugByPageId.get(id)?.pageId) {
					const ws = key.slice(0, key.indexOf('\u0000'));
					if (!otherWorkspaces.includes(ws)) otherWorkspaces.push(ws);
				}
			}
		}
		if (otherWorkspaces.length > 0 && !otherWorkspaces.includes(workspaceSlug)) {
			throw new MigrationValidationError(
				`${label} workspace "${workspaceSlug}" does not match referenced page workspace "${otherWorkspaces[0]}"`
			);
		}
		return null;
	};

	const resolveRecordWorkspace = async (
		rec: JsonRecord,
		fallbackSlug: string | undefined,
		label: string,
		parentMeta?: { workspaceSlug: string } | null
	): Promise<{ wsId: string; wsSlug: string }> => {
		const explicitRefs = [field(rec, 'workspaceId', 'workspace_id')].filter(
			(value) => typeof value === 'string' && value.trim().length > 0
		);
		let explicitId: string | null = null;
		if (explicitRefs.length > 0) {
			explicitId = await findWorkspaceRef(...explicitRefs);
			if (!explicitId) {
				throw new MigrationValidationError(
					`${label} references unknown workspace "${asString(explicitRefs[0])}"`
				);
			}
		}
		if (explicitId) {
			const wsSlug = workspaceSlugById.get(explicitId) ?? fallbackSlug ?? legacyWorkspaceSlug;
			if (parentMeta && parentMeta.workspaceSlug !== wsSlug) {
				throw new MigrationValidationError(
					`${label} workspace "${wsSlug}" does not match referenced page workspace "${parentMeta.workspaceSlug}"`
				);
			}
			processedWorkspaceSlugs.add(wsSlug);
			return { wsId: explicitId, wsSlug };
		}
		if (parentMeta) {
			const wsId =
				workspaceIdBySlug.get(parentMeta.workspaceSlug) ??
				(await findWorkspaceIdBySlug(parentMeta.workspaceSlug));
			if (!wsId) {
				throw new MigrationValidationError(
					`${label} references unknown workspace "${parentMeta.workspaceSlug}"`
				);
			}
			processedWorkspaceSlugs.add(parentMeta.workspaceSlug);
			return { wsId, wsSlug: parentMeta.workspaceSlug };
		}
		const wsId = await resolveWorkspace(fallbackSlug ?? legacyWorkspaceSlug);
		const wsSlug =
			workspaceSlugById.get(wsId) ??
			(await findWorkspaceIdBySlug(fallbackSlug ?? legacyWorkspaceSlug)
				? fallbackSlug ?? legacyWorkspaceSlug
				: 'default');
		return { wsId, wsSlug };
	};

	const resolvePageForRecord = async (
		rec: JsonRecord,
		pageRef: unknown,
		label: string
	): Promise<{
		wsId: string;
		wsSlug: string;
		meta: { workspaceSlug: string; slug: string; pageId: string } | null;
		pageId: string | null;
	}> => {
		const explicitRefs = [field(rec, 'workspaceId', 'workspace_id')].filter(
			(value) => typeof value === 'string' && value.trim().length > 0
		);
		let explicitId: string | null = null;
		if (explicitRefs.length > 0) {
			explicitId = await findWorkspaceRef(...explicitRefs);
			if (!explicitId) {
				throw new MigrationValidationError(
					`${label} references unknown workspace "${asString(explicitRefs[0])}"`
				);
			}
		}
		let parentMeta: { workspaceSlug: string; slug: string; pageId: string } | null = null;
		if (typeof pageRef === 'string' && pageRef.trim()) {
			if (explicitId) {
				const explicitSlug =
					workspaceSlugById.get(explicitId) ?? legacyWorkspaceSlug;
				const resolved = await resolvePageInWorkspace(
					explicitSlug,
					explicitId,
					pageRef,
					label
				);
				parentMeta = resolved?.meta ?? null;
			} else {
				parentMeta =
					findAnyPageMetaByOldId(pageRef, label) ??
					(pageSlugByPageId.get(pageRef) ?? null);
			}
		}
		if (explicitId) {
			const wsSlug = workspaceSlugById.get(explicitId) ?? fallbackLegacy(rec, legacyWorkspaceSlug);
			if (parentMeta && parentMeta.workspaceSlug !== wsSlug) {
				throw new MigrationValidationError(
					`${label} workspace "${wsSlug}" does not match referenced page workspace "${parentMeta.workspaceSlug}"`
				);
			}
			processedWorkspaceSlugs.add(wsSlug);
			return { wsId: explicitId, wsSlug, meta: parentMeta, pageId: parentMeta?.pageId ?? null };
		}
		if (parentMeta) {
			const wsId =
				workspaceIdBySlug.get(parentMeta.workspaceSlug) ??
				(await findWorkspaceIdBySlug(parentMeta.workspaceSlug));
			if (!wsId) {
				throw new MigrationValidationError(
					`${label} references unknown workspace "${parentMeta.workspaceSlug}"`
				);
			}
			processedWorkspaceSlugs.add(parentMeta.workspaceSlug);
			return { wsId, wsSlug: parentMeta.workspaceSlug, meta: parentMeta, pageId: parentMeta.pageId };
		}
		const wsId = await resolveWorkspace(fallbackLegacy(rec, legacyWorkspaceSlug));
		const wsSlug = workspaceSlugById.get(wsId) ?? legacyWorkspaceSlug;
		return { wsId, wsSlug, meta: null, pageId: null };
	};

	const fallbackLegacy = (rec: JsonRecord, fallback: string): string => {
		const explicit = field(rec, 'workspaceId', 'workspace_id');
		return typeof explicit === 'string' && explicit.trim() ? explicit : fallback;
	};

	const upsertWorkspace = async (
		slug: string,
		record: JsonRecord,
		oldId?: string
	): Promise<string> => {
		const id = stableUuid(`workspaces:${oldId ?? slug}`);
		const now = new Date().toISOString();
		const row = await client.query<{ id: string }>(
			`INSERT INTO workspaces (
				id, organization_id, slug, name, description, icon, home_path,
				show_drafts_in_sidebar, require_approval_for_edits, is_default,
				created_at, updated_at
			) VALUES (
				$1,
				coalesce(
					(SELECT id FROM organizations WHERE slug = $12 ORDER BY created_at LIMIT 1),
					'00000000-0000-4000-8000-000000000001'
				),
				$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
			)
			ON CONFLICT (organization_id, slug) DO UPDATE SET
				name = EXCLUDED.name,
				description = EXCLUDED.description,
				icon = EXCLUDED.icon,
				home_path = EXCLUDED.home_path,
				show_drafts_in_sidebar = EXCLUDED.show_drafts_in_sidebar,
				require_approval_for_edits = EXCLUDED.require_approval_for_edits,
				is_default = EXCLUDED.is_default,
				updated_at = EXCLUDED.updated_at
			RETURNING id`,
			[
				id,
				slug,
				asString(field(record, 'name'), slug),
				asString(field(record, 'description'), ''),
				asString(field(record, 'icon'), '📚'),
				asString(field(record, 'homePath', 'home_path'), 'home'),
				asBoolean(field(record, 'showDraftsInSidebar', 'show_drafts_in_sidebar'), true),
				asBoolean(field(record, 'requireApprovalForEdits', 'require_approval_for_edits'), false),
				asBoolean(field(record, 'isDefault', 'is_default'), false),
				asIso(field(record, 'createdAt', 'created_at'), now),
				asIso(field(record, 'updatedAt', 'updated_at'), now),
				'default'
			]
		);
		const actualId = row.rows[0].id;
		workspaceIdBySlug.set(slug, actualId);
		workspaceSlugById.set(actualId, slug);
		processedWorkspaceSlugs.add(slug);
		if (oldId) rememberGlobal(oldId, actualId);
		return actualId;
	};

	const resolveWorkspace = async (...refs: unknown[]): Promise<string> => {
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const mapped = globalIdMap.get(ref);
			if (mapped) {
				const slug = workspaceSlugById.get(mapped);
				if (slug) processedWorkspaceSlugs.add(slug);
				return mapped;
			}
			const bySlug = await findWorkspaceIdBySlug(ref);
			if (bySlug) {
				processedWorkspaceSlugs.add(ref);
				return bySlug;
			}
			if (isUuidLike(ref)) {
				const row = await client.query<{ id: string; slug: string }>(
					'SELECT id, slug FROM workspaces WHERE id = $1 LIMIT 1',
					[ref]
				);
				if (row.rows[0]) {
					workspaceIdBySlug.set(row.rows[0].slug, row.rows[0].id);
					workspaceSlugById.set(row.rows[0].id, row.rows[0].slug);
					processedWorkspaceSlugs.add(row.rows[0].slug);
					return row.rows[0].id;
				}
			}
		}
		// Legacy Surreal workspace IDs may look like `workspace:default`; fall back to slug.
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const slug = ref.includes(':') ? ref.slice(ref.indexOf(':') + 1) : ref;
			const existing = await findWorkspaceIdBySlug(slug);
			if (existing) {
				processedWorkspaceSlugs.add(slug);
				return existing;
			}
			return upsertWorkspace(slug, { slug, name: slug, isDefault: slug === 'default' }, ref);
		}
		const topSlug = asString(field(backup, 'workspaceSlug', 'workspace_slug'), 'default');
		const existing = await findWorkspaceIdBySlug(topSlug);
		if (existing) {
			processedWorkspaceSlugs.add(topSlug);
			return existing;
		}
		return upsertWorkspace(topSlug, { slug: topSlug, name: topSlug }, topSlug);
	};

	const upsertTag = async (
		workspaceId: string,
		rawTag: string
	): Promise<string | null> => {
		const name = rawTag.trim().toLowerCase();
		const slug = slugifyTag(rawTag);
		if (!slug) return null;
		const row = await client.query<{ id: string }>(
			`INSERT INTO tags (id, workspace_id, name, slug, created_at)
			 VALUES ($1,$2,$3,$4,$5)
			 ON CONFLICT (workspace_id, slug) DO UPDATE SET name = EXCLUDED.name
			 RETURNING id`,
			[stableUuid(`tags:${workspaceId}:${slug}`), workspaceId, name, slug, new Date().toISOString()]
		);
		return row.rows[0]?.id ?? null;
	};

	const resolveRoleIdBySlug = async (
		slug: string,
		workspaceSlug?: string
	): Promise<string | null> => {
		const key = workspaceSlug ? scopeKey(workspaceSlug, slug) : slug;
		const cached = roleIdBySlug.get(key);
		if (cached) return cached;
		const row = workspaceSlug
			? await client.query<{ id: string }>(
					`SELECT r.id FROM roles r
					 LEFT JOIN workspaces w ON w.id = r.workspace_id
					 WHERE r.slug = $1 AND (r.workspace_id IS NULL OR w.slug = $2)
					 ORDER BY (r.workspace_id IS NOT NULL) DESC LIMIT 1`,
					[slug, workspaceSlug]
				)
			: await client.query<{ id: string }>(
					'SELECT id FROM roles WHERE slug = $1 ORDER BY (workspace_id IS NOT NULL), id LIMIT 1',
					[slug]
				);
		const id = row.rows[0]?.id ?? null;
		if (id) roleIdBySlug.set(key, id);
		return id;
	};

	const resolveUserId = (...refs: unknown[]): string | null => {
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const mapped = globalIdMap.get(ref);
			if (mapped) return mapped;
			if (isUuidLike(ref)) return ref;
		}
		return null;
	};

	try {
		if (!databaseUrl && !options.allowNonTestDb) {
			const currentDb = await client.query<{ name: string }>(
				'SELECT current_database() AS name'
			);
			const targetName = currentDb.rows[0]?.name ?? '';
			if (!/test/i.test(targetName)) {
				throw new Error(
					`Refusing to migrate into non-test database "${targetName || '(unknown)'}" via programmatic API; ` +
						`explicitly set allowNonTestDb: true to override.`
				);
			}
		}
		await client.query('BEGIN');

		// 1. Workspaces (and legacy settings payload).
		for (const rec of asRecords(field(backup, 'workspaces'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const slug = asString(field(rec, 'slug'), oldId?.slice(oldId.indexOf(':') + 1) || '');
			if (!slug) continue;
			await upsertWorkspace(slug, rec, oldId);
		}

		const legacySettings = asRecord(field(backup, 'settings'));
		if (Object.keys(legacySettings).length > 0 || asRecords(field(backup, 'workspaces')).length === 0) {
			const wsId = await resolveWorkspace(legacyWorkspaceSlug);
			const wsSlug = workspaceSlugById.get(wsId) ?? legacyWorkspaceSlug;
			if (Object.keys(legacySettings).length > 0) {
				const settingsValue = {
					siteTitle: asString(field(legacySettings, 'siteTitle', 'site_title'), wsSlug),
					siteDescription: asString(field(legacySettings, 'siteDescription', 'site_description'), ''),
					homePath: asString(field(legacySettings, 'homePath', 'home_path'), 'home'),
					showDraftsInSidebar: asBoolean(
						field(legacySettings, 'showDraftsInSidebar', 'show_drafts_in_sidebar'),
						true
					),
					requireApprovalForEdits: asBoolean(
						field(legacySettings, 'requireApprovalForEdits', 'require_approval_for_edits'),
						false
					)
				};
				await client.query(
					`UPDATE workspaces SET
						name = $2, description = $3, home_path = $4,
						show_drafts_in_sidebar = $5, require_approval_for_edits = $6, updated_at = $7
					 WHERE id = $1`,
					[
						wsId,
						settingsValue.siteTitle,
						settingsValue.siteDescription,
						settingsValue.homePath,
						settingsValue.showDraftsInSidebar,
						settingsValue.requireApprovalForEdits,
						asIso(field(legacySettings, 'updatedAt', 'updated_at'))
					]
				);
				const now = new Date().toISOString();
				await client.query(
					`INSERT INTO settings (id, workspace_id, key, value, created_at, updated_at)
					 VALUES ($1,$2,'workspace',$3::jsonb,$4,$5)
					 ON CONFLICT (workspace_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
					[
						stableUuid(`settings:${wsId}:workspace`),
						wsId,
						JSON.stringify(settingsValue),
						now,
						now
					]
				);
			}
		}

		// 2. Roles (before users/memberships) and users.
		for (const rec of asRecords(field(backup, 'roles'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const slug = asString(field(rec, 'slug'));
			if (!slug) continue;
			const workspaceRef = field(rec, 'workspaceId', 'workspace_id');
			const workspaceUuid = workspaceRef ? await resolveWorkspace(workspaceRef) : null;
			const workspaceSlug = workspaceUuid ? workspaceSlugById.get(workspaceUuid) : null;
			const now = new Date().toISOString();
			const existingRole = workspaceUuid
				? await client.query<{ id: string }>(
						'SELECT id FROM roles WHERE workspace_id = $1 AND slug = $2 LIMIT 1',
						[workspaceUuid, slug]
					)
				: await client.query<{ id: string }>(
						'SELECT id FROM roles WHERE workspace_id IS NULL AND slug = $1 LIMIT 1',
						[slug]
					);
			let actualId: string;
			if (existingRole.rows[0]) {
				actualId = existingRole.rows[0].id;
				await client.query(
					`UPDATE roles SET
						name = $2, description = $3, permissions = $4::jsonb,
						page_rules = $5::jsonb, is_system = $6, updated_at = $7
					 WHERE id = $1`,
					[
						actualId,
						asString(field(rec, 'name'), slug),
						asString(field(rec, 'description'), ''),
						JSON.stringify(asStringArray(field(rec, 'permissions'))),
						JSON.stringify(asRecords(field(rec, 'pageRules', 'page_rules', 'pageRulesJson', 'page_rules_json'))),
						asBoolean(field(rec, 'isSystem', 'is_system'), false),
						asIso(field(rec, 'updatedAt', 'updated_at'), now)
					]
				);
			} else {
				actualId = stableUuid(`roles:${workspaceSlug ?? 'global'}:${oldId ?? slug}`);
				await client.query(
					`INSERT INTO roles (
						id, workspace_id, slug, name, description, permissions, page_rules, is_system, created_at, updated_at
					 ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)`,
					[
						actualId,
						workspaceUuid,
						slug,
						asString(field(rec, 'name'), slug),
						asString(field(rec, 'description'), ''),
						JSON.stringify(asStringArray(field(rec, 'permissions'))),
						JSON.stringify(asRecords(field(rec, 'pageRules', 'page_rules', 'pageRulesJson', 'page_rules_json'))),
						asBoolean(field(rec, 'isSystem', 'is_system'), false),
						asIso(field(rec, 'createdAt', 'created_at'), now),
						asIso(field(rec, 'updatedAt', 'updated_at'), now)
					]
				);
			}
			if (workspaceSlug) roleIdBySlug.set(scopeKey(workspaceSlug, slug), actualId);
			else roleIdBySlug.set(slug, actualId);
			rememberGlobal(oldId, actualId);
		}

		for (const rec of asRecords(field(backup, 'users'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const email = asString(field(rec, 'email')).trim().toLowerCase();
			if (!email) continue;
			const explicitHash = asString(field(rec, 'passwordHash', 'password_hash'));
			const plainPassword = asString(field(rec, 'password'));
			const passwordHash = explicitHash || (plainPassword ? await hashPlainPassword(plainPassword) : '');
			const now = new Date().toISOString();
			const row = await client.query<{ id: string }>(
				`INSERT INTO users (
					id, email, name, role, password_hash, avatar_color, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
				 ON CONFLICT (email) DO UPDATE SET
					name = EXCLUDED.name,
					role = EXCLUDED.role,
					avatar_color = EXCLUDED.avatar_color,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(`users:${oldId ?? email}`),
					email,
					asString(field(rec, 'name'), email.split('@')[0] || 'User'),
					asString(field(rec, 'role'), 'editor'),
					passwordHash,
					asString(field(rec, 'avatarColor', 'avatar_color'), '#6366f1'),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			const actualId = row.rows[0].id;
			rememberGlobal(oldId, actualId);

			// Auto-add the imported user to their workspace (or legacy workspace) with role_id.
			const userWorkspace = await resolveWorkspace(
				field(rec, 'workspaceId', 'workspace_id'),
				legacyWorkspaceSlug
			);
			const userWorkspaceSlug = workspaceSlugById.get(userWorkspace) ?? legacyWorkspaceSlug;
			const roleSlug = asString(field(rec, 'role'), 'editor');
			let roleId =
				roleIdBySlug.get(scopeKey(userWorkspaceSlug, roleSlug)) ??
				(await resolveRoleIdBySlug(roleSlug, userWorkspaceSlug));
			if (!roleId) {
				roleId =
					roleIdBySlug.get('viewer') ??
					(await resolveRoleIdBySlug('viewer', userWorkspaceSlug)) ??
					null;
			}
			await client.query(
				`INSERT INTO workspace_members (id, workspace_id, user_id, role_id, joined_at, created_at, updated_at)
				 VALUES ($1,$2,$3,$4,$5,$5,$5)
				 ON CONFLICT (workspace_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id, updated_at = EXCLUDED.updated_at`,
				[stableUuid(`workspace_members:${userWorkspace}:${actualId}`), userWorkspace, actualId, roleId, now]
			);
			// Two-layer authorization requires an explicit active Better Auth
			// organization member row in addition to workspace_members.
			await client.query(
				`INSERT INTO member (organization_id, user_id, role)
				 SELECT o.id, $1, $2 FROM organizations o WHERE o.slug = 'default'
				 ON CONFLICT (organization_id, user_id) DO NOTHING`,
				[actualId, roleSlug === 'admin' || roleSlug === 'owner' ? 'owner' : 'member']
			);
			incrementImport(userWorkspaceSlug, 'workspace_members');
		}

		for (const rec of asRecords(field(backup, 'workspaceMembers', 'workspace_members'))) {
			const wsId = await resolveWorkspace(
				field(rec, 'workspaceId', 'workspace_id'),
				legacyWorkspaceSlug
			);
			const wsSlug = workspaceSlugById.get(wsId) ?? legacyWorkspaceSlug;
			const userId = resolveUserId(field(rec, 'userId', 'user_id'));
			if (!userId) continue;
			const roleRef = field(rec, 'roleId', 'role_id', 'roleSlug', 'role_slug', 'role');
			let roleId = typeof roleRef === 'string' ? globalIdMap.get(roleRef) ?? null : null;
			if (!roleId && typeof roleRef === 'string' && isUuidLike(roleRef)) roleId = roleRef;
			if (!roleId && typeof roleRef === 'string') {
				roleId =
					roleIdBySlug.get(scopeKey(wsSlug, roleRef)) ??
					(await resolveRoleIdBySlug(roleRef, wsSlug));
			}
			const joinedAt = asIso(field(rec, 'joinedAt', 'joined_at'));
			await client.query(
				`INSERT INTO workspace_members (id, workspace_id, user_id, role_id, joined_at, created_at, updated_at)
				 VALUES ($1,$2,$3,$4,$5,$6,$7)
				 ON CONFLICT (workspace_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id, updated_at = EXCLUDED.updated_at`,
				[
					stableUuid(`workspace_members:${wsId}:${userId}`),
					wsId,
					userId,
					roleId,
					joinedAt,
					asIso(field(rec, 'createdAt', 'created_at'), joinedAt),
					asIso(field(rec, 'updatedAt', 'updated_at'), joinedAt)
				]
			);
			incrementImport(wsSlug, 'workspace_members');
		}

		// 3. Folders.
		for (const rec of asRecords(field(backup, 'folders'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const folderPath = asString(field(rec, 'path', 'folderPath', 'folder_path'));
			const { wsId, wsSlug } = await resolveRecordWorkspace(
				rec,
				legacyWorkspaceSlug,
				`Folder ${oldId ?? '(unknown)'}`
			);
			if (!folderPath) continue;
			const now = new Date().toISOString();
			const row = await client.query<{ id: string }>(
				`INSERT INTO folders (id, workspace_id, path, label, icon, created_at, updated_at)
				 VALUES ($1,$2,$3,$4,$5,$6,$7)
				 ON CONFLICT (workspace_id, path) DO UPDATE SET
					label = EXCLUDED.label, icon = EXCLUDED.icon, updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(`folders:${wsId}:${folderPath}`),
					wsId,
					folderPath,
					asString(field(rec, 'label'), ''),
					asString(field(rec, 'icon'), ''),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			remember(wsSlug, oldId, row.rows[0].id);
			incrementImport(wsSlug, 'folders');
		}

		// 4. Pages (+ normalized tags).
		const pageRecords = asRecords(field(backup, 'pages'));
		const processedPages: Array<{
			record: JsonRecord;
			meta: { workspaceSlug: string; slug: string; pageId: string };
			sourceContent: string;
		}> = [];
		for (const rec of pageRecords) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const slug = asString(field(rec, 'slug', 'path')).trim();
			if (!slug) continue;
			const { wsId, wsSlug } = await resolveRecordWorkspace(
				rec,
				legacyWorkspaceSlug,
				`Page ${oldId ?? slug}`
			);
			const tags = asStringArray(field(rec, 'tags')).map((tag) => tag.toLowerCase());
			const frontmatterInput = asRecord(field(rec, 'frontmatter'));
			const frontmatter = { ...frontmatterInput, tags };
			const statusRaw = asString(field(rec, 'status', 'publishState', 'publish_state'), 'published');
			const status = statusRaw === 'draft' ? 'draft' : 'published';
			const visibilityRaw = asString(field(rec, 'visibility'), 'workspace');
			const visibility = ['public', 'workspace', 'private'].includes(visibilityRaw)
				? visibilityRaw
				: 'workspace';
			const now = new Date().toISOString();
			const sourceContent = asString(field(rec, 'content'), '');
			const row = await client.query<{ id: string }>(
				`INSERT INTO pages (
					id, workspace_id, slug, title, description, icon, content, status, visibility,
					frontmatter, is_pinned, is_locked, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14)
				 ON CONFLICT (workspace_id, slug) DO UPDATE SET
					title = EXCLUDED.title,
					description = EXCLUDED.description,
					icon = EXCLUDED.icon,
					content = EXCLUDED.content,
					status = EXCLUDED.status,
					visibility = EXCLUDED.visibility,
					frontmatter = EXCLUDED.frontmatter,
					is_pinned = EXCLUDED.is_pinned,
					is_locked = EXCLUDED.is_locked,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(`pages:${wsId}:${slug}`),
					wsId,
					slug,
					asString(field(rec, 'title'), slug),
					asString(field(rec, 'description'), ''),
					asString(field(rec, 'icon'), ''),
					sourceContent,
					status,
					visibility,
					JSON.stringify(frontmatter),
					asBoolean(field(rec, 'isPinned', 'is_pinned'), false),
					asBoolean(field(rec, 'isLocked', 'is_locked'), false),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			const pageId = row.rows[0].id;
			const meta = registerPageMeta(wsSlug, slug, pageId, oldId);
			pageIdByWorkspaceSlug.set(`${wsSlug}\u0000${slug}`, pageId);
			if (oldId) remember(wsSlug, oldId, pageId);
			processedPages.push({ record: rec, meta, sourceContent });
			sourcePageContents.set(scopeKey(wsSlug, slug), {
				workspaceSlug: wsSlug,
				pageId,
				slug,
				content: sourceContent
			});
			incrementImport(wsSlug, 'pages');
			for (const tag of tags) {
				const tagSlug = slugifyTag(tag);
				if (!tagSlug) continue;
				const tagKey = `${wsId}:${tagSlug}`;
				const tagId = await upsertTag(wsId, tag);
				if (!tagId) continue;
				if (!importedTagKeys.has(tagKey)) {
					importedTagKeys.add(tagKey);
					incrementImport(wsSlug, 'tags');
				}
				await client.query(
					`INSERT INTO page_tags (workspace_id, page_id, tag_id, created_at)
					 VALUES ($1,$2,$3,$4)
					 ON CONFLICT (page_id, tag_id) DO NOTHING`,
					[wsId, pageId, tagId, now]
				);
				incrementImport(wsSlug, 'page_tags');
			}
		}

		// 5. Page versions.
		for (const rec of asRecords(field(backup, 'versions', 'pageVersions', 'page_versions'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const pageRef = field(rec, 'pageId', 'page_id');
			const resolvedPage = await resolvePageForRecord(
				rec,
				pageRef,
				`Version ${oldId ?? '(unknown)'}`
			);
			if (!resolvedPage.pageId) {
				throw new MigrationValidationError(
					`Version ${oldId ?? '(unknown)'} references unknown page ${asString(pageRef)}`
				);
			}
			const pageUuid = resolvedPage.pageId;
			const pageMeta = resolvedPage.meta;
			const { wsId, wsSlug } = resolvedPage;
			const versionNumber = Math.trunc(asNumber(field(rec, 'versionNumber', 'version_number'), 1));
			const actionRaw = asString(field(rec, 'action'), 'updated');
			const action = ['created', 'updated', 'moved', 'restored'].includes(actionRaw) ? actionRaw : 'updated';
			const tags = asStringArray(field(rec, 'tags')).map((tag) => tag.toLowerCase());
			const frontmatter = { ...asRecord(field(rec, 'frontmatter')), tags };
			const row = await client.query<{ id: string }>(
				`INSERT INTO page_versions (
					id, workspace_id, page_id, version_number, action, slug, title,
					description, content, tags, frontmatter, reason, created_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13)
				 ON CONFLICT (page_id, version_number) DO UPDATE SET
					action = EXCLUDED.action,
					slug = EXCLUDED.slug,
					title = EXCLUDED.title,
					description = EXCLUDED.description,
					content = EXCLUDED.content,
					tags = EXCLUDED.tags,
					frontmatter = EXCLUDED.frontmatter,
					reason = EXCLUDED.reason
				 RETURNING id`,
				[
					stableUuid(`page_versions:${pageUuid}:${versionNumber}`),
					wsId,
					pageUuid,
					versionNumber,
					action,
					asString(field(rec, 'path', 'slug'), pageMeta?.slug ?? ''),
					asString(field(rec, 'title'), ''),
					asString(field(rec, 'description'), ''),
					asString(field(rec, 'content'), ''),
					JSON.stringify(tags),
					JSON.stringify(frontmatter),
					asString(field(rec, 'reason'), ''),
					asIso(field(rec, 'createdAt', 'created_at'))
				]
			);
			remember(wsSlug, oldId, row.rows[0].id);
			incrementImport(wsSlug, 'page_versions');
		}

		// 6. Links (from pages.outboundTargets + optional explicit links array).
		const addLink = async (
			wsId: string,
			wsSlug: string,
			sourcePageId: string,
			sourceSlug: string,
			targetSlug: string,
			linkText: string | null = null,
			createdAt = new Date().toISOString(),
			targetPageIdOverride?: string | null
		): Promise<void> => {
			if (!targetSlug || targetSlug === sourceSlug) return;
			const targetPageId =
				targetPageIdOverride === undefined
					? pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${targetSlug}`) ?? null
					: targetPageIdOverride;
			await client.query(
				`INSERT INTO page_links (
					id, workspace_id, source_page_id, target_page_id, target_slug, link_text, created_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7)
				 ON CONFLICT (source_page_id, target_slug) DO UPDATE SET
					target_page_id = EXCLUDED.target_page_id
				 `,
				[
					stableUuid(`page_links:${sourcePageId}:${targetSlug}`),
					wsId,
					sourcePageId,
					targetPageId,
					targetSlug,
					linkText ?? targetSlug,
					createdAt
				]
			);
			incrementImport(wsSlug, 'page_links');
		};

		for (const page of processedPages) {
			const rec = page.record;
			const { meta: pageMeta } = page;
			const wsId = await resolveWorkspace(pageMeta.workspaceSlug);
			const targetPaths = asStringArray(field(rec, 'outboundTargets', 'outbound_targets'));
			const createdAt = asIso(field(rec, 'createdAt', 'created_at'));
			for (const target of targetPaths) {
				await addLink(
					wsId,
					pageMeta.workspaceSlug,
					pageMeta.pageId,
					pageMeta.slug,
					target,
					target,
					createdAt
				);
			}
		}

		for (const rec of asRecords(field(backup, 'links', 'pageLinks', 'page_links'))) {
			const sourceRef = field(rec, 'sourcePageId', 'source_page_id', 'sourceId', 'source_id', 'from');
			const sourceResolved = await resolvePageForRecord(rec, sourceRef, 'Link');
			let sourceMeta = sourceResolved.meta;
			const sourceSlugField = asString(
				field(rec, 'sourceSlug', 'source_slug', 'sourcePath', 'source_path')
			);
			if (!sourceMeta && sourceSlugField) {
				const wsSlug =
					sourceResolved.wsSlug ??
					asString(field(rec, 'workspaceSlug', 'workspace_slug'), legacyWorkspaceSlug);
				const wsId = await resolveWorkspace(wsSlug);
				const pageId = pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${sourceSlugField}`);
				if (!pageId) {
					throw new MigrationValidationError(
						`Link references unknown source page ${asString(sourceRef)}`
					);
				}
				sourceMeta = { workspaceSlug: wsSlug, slug: sourceSlugField, pageId };
				void wsId;
			}
			if (!sourceMeta) {
				throw new MigrationValidationError(
					`Link references unknown source page ${asString(sourceRef)}`
				);
			}
			const wsSlug = sourceMeta.workspaceSlug;
			const wsId = await resolveWorkspace(wsSlug);
			const targetRef = field(rec, 'targetPageId', 'target_page_id', 'targetId', 'target_id', 'to');
			let targetPageId: string | null = null;
			let targetMeta: { workspaceSlug: string; slug: string; pageId: string } | null = null;
			if (typeof targetRef === 'string' && targetRef.trim()) {
				const resolvedTarget = await resolvePageInWorkspace(
					wsSlug,
					wsId,
					targetRef,
					'Link target'
				);
				targetPageId = resolvedTarget?.pageId ?? null;
				targetMeta = resolvedTarget?.meta ?? null;
			}
			let targetSlug = asString(field(rec, 'targetSlug', 'target_slug', 'targetPath', 'target_path'));
			if (!targetSlug && targetPageId) {
				for (const [key, id] of pageIdByWorkspaceSlug) {
					if (id === targetPageId && key.startsWith(`${wsSlug}\u0000`)) {
						targetSlug = key.slice(wsSlug.length + 1);
						break;
					}
				}
			}
			if (!targetSlug && targetMeta) targetSlug = targetMeta.slug;
			if (!targetSlug) continue;
			await addLink(
				wsId,
				wsSlug,
				sourceMeta.pageId,
				sourceMeta.slug,
				targetSlug,
				asString(field(rec, 'linkText', 'link_text'), targetSlug),
				asIso(field(rec, 'createdAt', 'created_at')),
				targetPageId ?? (targetSlug ? null : undefined)
			);
		}

		// 7. Comments (two-pass for parent replies).
		const commentParentUpdates: Array<{
			commentId: string;
			workspaceId: string;
			wsSlug: string;
			parentRef: string;
		}> = [];
		for (const rec of asRecords(field(backup, 'comments'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const pageRef = field(rec, 'pageId', 'page_id');
			let resolvedPage = await resolvePageForRecord(
				rec,
				pageRef,
				`Comment ${oldId ?? '(unknown)'}`
			);
			if (!resolvedPage.pageId && typeof pageRef === 'string') {
				const candidateSlug = pageRef;
				const workspaceCandidates = [
					...(resolvedPage.wsSlug ? [resolvedPage.wsSlug] : []),
					legacyWorkspaceSlug,
					...processedWorkspaceSlugs
				];
				for (const wsSlug of new Set(workspaceCandidates)) {
					const found = pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${candidateSlug}`);
					if (found) {
						const meta = pageSlugByPageId.get(found)!;
						resolvedPage = {
							...resolvedPage,
							wsSlug,
							meta,
							pageId: found
						};
						break;
					}
				}
			}
			const pageUuid = resolvedPage.pageId;
			const pageMeta = resolvedPage.meta;
			if (!pageUuid) {
				throw new MigrationValidationError(
					`Comment ${oldId ?? '(unknown)'} references unknown page ${asString(pageRef)}`
				);
			}
			const { wsId, wsSlug } = resolvedPage;
			const now = new Date().toISOString();
			const row = await client.query<{ id: string }>(
				`INSERT INTO comments (
					id, workspace_id, page_id, parent_id, author_id, author_name, body,
					quote_text, section_id, is_resolved, created_at, updated_at
				 ) VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,$11)
				 ON CONFLICT (id) DO UPDATE SET
					page_id = EXCLUDED.page_id,
					author_name = EXCLUDED.author_name,
					body = EXCLUDED.body,
					quote_text = EXCLUDED.quote_text,
					section_id = EXCLUDED.section_id,
					is_resolved = EXCLUDED.is_resolved,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(
						`comments:${wsSlug}:${oldId ?? `${pageUuid}:${contentFingerprint(rec)}`}`
					),
					wsId,
					pageUuid,
					resolveUserId(field(rec, 'authorId', 'author_id')),
					asString(field(rec, 'authorName', 'author_name'), 'Local Author'),
					asString(field(rec, 'body'), ''),
					asString(field(rec, 'quoteText', 'quote_text'), ''),
					asString(field(rec, 'sectionId', 'section_id'), ''),
					asBoolean(field(rec, 'isResolved', 'is_resolved'), false),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			const actualId = row.rows[0].id;
			remember(wsSlug, oldId, actualId);
			incrementImport(wsSlug, 'comments');
			const parentRef = asString(field(rec, 'parentId', 'parent_id'));
			if (parentRef) {
				commentParentUpdates.push({ commentId: actualId, workspaceId: wsId, wsSlug, parentRef });
			}
			void pageMeta;
		}
		for (const update of commentParentUpdates) {
			const parentId = idMap.get(scopeKey(update.wsSlug, update.parentRef));
			if (!parentId) {
				const other = [...idMap.entries()].find(
					([key]) =>
						key.endsWith(`\u0000${update.parentRef}`) &&
						key.slice(0, key.indexOf('\u0000')) !== update.wsSlug
				);
				if (other) {
					throw new MigrationValidationError(
						`Comment reply "${update.parentRef}" belongs to another workspace (${other[0].split('\u0000')[0]})`
					);
				}
				continue;
			}
			await client.query(
				'UPDATE comments SET parent_id = $1 WHERE id = $2 AND workspace_id = $3',
				[parentId, update.commentId, update.workspaceId]
			);
		}

		// 8. Approvals.
		for (const rec of asRecords(field(backup, 'approvals'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const pageRef = field(rec, 'pageId', 'page_id');
			const resolved = await resolvePageForRecord(
				rec,
				pageRef,
				`Approval ${oldId ?? '(unknown)'}`
			);
			const pageUuid = resolved.pageId;
			const pageMeta = resolved.meta;
			const { wsId, wsSlug } = resolved;
			const proposedStatus = asString(
				field(rec, 'proposedStatus', 'proposed_status', 'proposedPublishState', 'proposed_publish_state'),
				'published'
			);
			const statusRaw = asString(field(rec, 'status'), 'pending');
			const status = ['pending', 'approved', 'rejected'].includes(statusRaw) ? statusRaw : 'pending';
			const now = new Date().toISOString();
			const key = oldId
				? `approvals:${wsSlug}:${oldId}`
				: fallbackStableKey(`approvals`, wsId, rec);
			const row = await client.query<{ id: string }>(
				`INSERT INTO approvals (
					id, workspace_id, page_id, page_slug, base_version_number, proposed_title,
					proposed_description, proposed_icon, proposed_content, proposed_tags,
					proposed_status, reason, status, author_id, author_name, reviewer_id,
					reviewer_name, review_note, created_at, reviewed_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
				 ON CONFLICT (id) DO UPDATE SET
					page_id = EXCLUDED.page_id,
					page_slug = EXCLUDED.page_slug,
					proposed_title = EXCLUDED.proposed_title,
					proposed_description = EXCLUDED.proposed_description,
					proposed_content = EXCLUDED.proposed_content,
					proposed_tags = EXCLUDED.proposed_tags,
					proposed_status = EXCLUDED.proposed_status,
					reason = EXCLUDED.reason,
					status = EXCLUDED.status,
					reviewer_id = EXCLUDED.reviewer_id,
					reviewer_name = EXCLUDED.reviewer_name,
					review_note = EXCLUDED.review_note,
					reviewed_at = EXCLUDED.reviewed_at
				 RETURNING id`,
				[
					stableUuid(key),
					wsId,
					pageUuid,
					asString(field(rec, 'pagePath', 'page_path', 'pageSlug', 'page_slug'), pageMeta?.slug ?? ''),
					Math.trunc(asNumber(field(rec, 'baseVersionNumber', 'base_version_number'), 1)),
					asString(field(rec, 'proposedTitle', 'proposed_title'), ''),
					asString(field(rec, 'proposedDescription', 'proposed_description'), ''),
					asString(field(rec, 'proposedIcon', 'proposed_icon'), ''),
					asString(field(rec, 'proposedContent', 'proposed_content'), ''),
					JSON.stringify(asStringArray(field(rec, 'proposedTags', 'proposed_tags'))),
					proposedStatus === 'draft' ? 'draft' : 'published',
					asString(field(rec, 'reason'), ''),
					status,
					resolveUserId(field(rec, 'authorId', 'author_id')),
					asString(field(rec, 'authorName', 'author_name'), 'Local Author'),
					resolveUserId(field(rec, 'reviewerId', 'reviewer_id')),
					asString(field(rec, 'reviewerName', 'reviewer_name'), ''),
					asString(field(rec, 'reviewNote', 'review_note'), ''),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asNullableIso(field(rec, 'reviewedAt', 'reviewed_at'))
				]
			);
			remember(wsSlug, oldId, row.rows[0].id);
			incrementImport(wsSlug, 'approvals');
		}

		// 9. Assets.
		for (const rec of asRecords(field(backup, 'assets'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const storedName = asString(field(rec, 'storedName', 'stored_name'));
			if (!storedName) continue;
			const { wsId, wsSlug } = await resolveRecordWorkspace(
				rec,
				legacyWorkspaceSlug,
				`Asset ${oldId ?? storedName}`
			);
			const row = await client.query<{ id: string }>(
				`INSERT INTO assets (
					id, workspace_id, file_name, stored_name, mime_type, kind, size_bytes, uploaded_by, created_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
				 ON CONFLICT (stored_name) DO UPDATE SET
					file_name = EXCLUDED.file_name,
					mime_type = EXCLUDED.mime_type,
					kind = EXCLUDED.kind,
					size_bytes = EXCLUDED.size_bytes
				 RETURNING id`,
				[
					stableUuid(
						oldId
							? `assets:${wsSlug}:${oldId}`
							: fallbackStableKey('assets', wsId, rec)
					),
					wsId,
					asString(field(rec, 'fileName', 'file_name'), storedName),
					storedName,
					asString(field(rec, 'mimeType', 'mime_type'), 'application/octet-stream'),
					asString(field(rec, 'kind'), 'other'),
					Math.trunc(asNumber(field(rec, 'sizeBytes', 'size_bytes'), 0)),
					resolveUserId(field(rec, 'uploadedBy', 'uploaded_by')),
					asIso(field(rec, 'createdAt', 'created_at'))
				]
			);
			remember(wsSlug, oldId, row.rows[0].id);
			incrementImport(wsSlug, 'assets');
		}

		// 10. Drawings.
		for (const rec of asRecords(field(backup, 'drawings'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const { wsId, wsSlug } = await resolveRecordWorkspace(
				rec,
				legacyWorkspaceSlug,
				`Drawing ${oldId ?? '(unknown)'}`
			);
			const canvasData = normalizeCanvasData(rec);
			const elements = Array.isArray(field(canvasData, 'elements')) ? (field(canvasData, 'elements') as unknown[]) : [];
			const now = new Date().toISOString();
			const fallbackKey = fallbackStableKey('drawings', wsId, rec);
			const row = await client.query<{ id: string }>(
				`INSERT INTO drawings (
					id, workspace_id, title, description, canvas_data, element_count,
					created_by, created_by_name, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10)
				 ON CONFLICT (id) DO UPDATE SET
					workspace_id = EXCLUDED.workspace_id,
					title = EXCLUDED.title,
					description = EXCLUDED.description,
					canvas_data = EXCLUDED.canvas_data,
					element_count = EXCLUDED.element_count,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(oldId ? `drawings:${wsSlug}:${oldId}` : fallbackKey),
					wsId,
					asString(field(rec, 'title'), 'Untitled Drawing'),
					asString(field(rec, 'description'), ''),
					JSON.stringify(canvasData),
					Math.trunc(asNumber(field(rec, 'elementCount', 'element_count'), elements.length)),
					resolveUserId(field(rec, 'createdById', 'created_by_id', 'createdByUuid', 'created_by_uuid')),
					asString(
						field(rec, 'createdByName', 'created_by_name', 'createdBy', 'created_by'),
						'Local Author'
					),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			remember(wsSlug, oldId, row.rows[0].id);
			incrementImport(wsSlug, 'drawings');
		}

		// 11. Notes.
		for (const rec of asRecords(field(backup, 'notes'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const { wsId, wsSlug } = await resolveRecordWorkspace(
				rec,
				legacyWorkspaceSlug,
				`Note ${oldId ?? '(unknown)'}`
			);
			const linkedPageRef = field(rec, 'linkedPageId', 'linked_page_id');
			let linkedPageId: string | null = null;
			if (typeof linkedPageRef === 'string' && linkedPageRef.trim()) {
				const resolved = await resolvePageInWorkspace(
					wsSlug,
					wsId,
					linkedPageRef,
					`Note ${oldId ?? '(unknown)'}`
				);
				linkedPageId = resolved?.pageId ?? null;
			}
			if (!linkedPageId) {
				const linkedPath = asString(field(rec, 'linkedPagePath', 'linked_page_path'));
				if (linkedPath) linkedPageId = pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${linkedPath}`) ?? null;
			}
			const dailyDate = asString(field(rec, 'dailyDate', 'daily_date')).trim();
			const color = asString(field(rec, 'color'), 'default');
			const now = new Date().toISOString();
			const fallbackKey = fallbackStableKey('notes', wsId, rec);
			const row = await client.query<{ id: string }>(
				`INSERT INTO notes (
					id, workspace_id, title, content, tags, color, is_pinned, is_archived,
					is_daily, daily_date, linked_page_id, author_id, author_name, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
				 ON CONFLICT (id) DO UPDATE SET
					workspace_id = EXCLUDED.workspace_id,
					title = EXCLUDED.title,
					content = EXCLUDED.content,
					tags = EXCLUDED.tags,
					color = EXCLUDED.color,
					is_pinned = EXCLUDED.is_pinned,
					is_archived = EXCLUDED.is_archived,
					is_daily = EXCLUDED.is_daily,
					daily_date = EXCLUDED.daily_date,
					linked_page_id = EXCLUDED.linked_page_id,
					author_name = EXCLUDED.author_name,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(oldId ? `notes:${wsSlug}:${oldId}` : fallbackKey),
					wsId,
					asString(field(rec, 'title'), ''),
					asString(field(rec, 'content'), ''),
					JSON.stringify(asStringArray(field(rec, 'tags')).map((tag) => tag.toLowerCase())),
					['default', 'amber', 'emerald', 'sky', 'violet', 'rose'].includes(color) ? color : 'default',
					asBoolean(field(rec, 'isPinned', 'is_pinned'), false),
					asBoolean(field(rec, 'isArchived', 'is_archived'), false),
					asBoolean(field(rec, 'isDaily', 'is_daily'), false),
					dailyDate ? dailyDate : null,
					linkedPageId,
					resolveUserId(field(rec, 'authorId', 'author_id')),
					asString(field(rec, 'authorName', 'author_name'), 'Local Author'),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			remember(wsSlug, oldId, row.rows[0].id);
			incrementImport(wsSlug, 'notes');
		}

		// 12. Kanban boards, columns, and tasks.
		const boardIdByOldId = new Map<string, string>();
		for (const rec of asRecords(field(backup, 'kanbanBoards', 'kanban_boards', 'boards'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const { wsId, wsSlug } = await resolveRecordWorkspace(
				rec,
				legacyWorkspaceSlug,
				`Kanban board ${oldId ?? '(unknown)'}`
			);
			const now = new Date().toISOString();
			const fallbackKey = fallbackStableKey('kanban_boards', wsId, rec);
			const boardRow = await client.query<{ id: string }>(
				`INSERT INTO kanban_boards (
					id, workspace_id, title, description, icon, is_default,
					created_by, created_by_name, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
				 ON CONFLICT (id) DO UPDATE SET
					workspace_id = EXCLUDED.workspace_id,
					title = EXCLUDED.title,
					description = EXCLUDED.description,
					icon = EXCLUDED.icon,
					is_default = EXCLUDED.is_default,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(oldId ? `kanban_boards:${wsSlug}:${oldId}` : fallbackKey),
					wsId,
					asString(field(rec, 'title'), 'Untitled Board'),
					asString(field(rec, 'description'), ''),
					asString(field(rec, 'icon'), '??'),
					asBoolean(field(rec, 'isDefault', 'is_default'), false),
					resolveUserId(field(rec, 'createdById', 'created_by_id', 'createdByUuid', 'created_by_uuid')),
					asString(field(rec, 'createdByName', 'created_by_name', 'createdBy', 'created_by'), 'Local Author'),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			const boardId = boardRow.rows[0].id;
			if (oldId) {
				remember(wsSlug, oldId, boardId);
				boardIdByOldId.set(scopeKey(wsSlug, oldId), boardId);
			}
			incrementImport(wsSlug, 'kanban_boards');
			const columns = asRecords(field(rec, 'columns', 'columnsJson', 'columns_json'));
			for (let index = 0; index < columns.length; index += 1) {
				const column = columns[index];
				const key = asString(field(column, 'id', 'key'), `column-${index + 1}`);
				const title = asString(field(column, 'title'), key);
				const color = asString(field(column, 'color'), 'sky');
				const position = Math.trunc(asNumber(field(column, 'position'), index));
				const columnRow = await client.query<{ id: string }>(
					`INSERT INTO kanban_columns (
						id, workspace_id, board_id, key, title, color, wip_limit, position, created_at, updated_at
					 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
					 ON CONFLICT (board_id, key) DO UPDATE SET
						title = EXCLUDED.title,
						color = EXCLUDED.color,
						wip_limit = EXCLUDED.wip_limit,
						position = EXCLUDED.position,
						updated_at = EXCLUDED.updated_at
					 RETURNING id`,
					[
						stableUuid(`kanban_columns:${boardId}:${key}`),
						wsId,
						boardId,
						key,
						title,
						['slate', 'sky', 'amber', 'emerald', 'violet', 'rose'].includes(color) ? color : 'sky',
						Math.trunc(asNumber(field(column, 'wipLimit', 'wip_limit'), 0)),
						position,
						asIso(field(column, 'createdAt', 'created_at'), now),
						asIso(field(column, 'updatedAt', 'updated_at'), now)
					]
				);
				if (oldId && asString(field(column, 'id'))) {
					remember(
						wsSlug,
						`${oldId}:${asString(field(column, 'id'))}`,
						columnRow.rows[0].id
					);
				}
				incrementImport(wsSlug, 'kanban_columns');
			}
		}

		const resolveBoardForTask = async (
			rec: JsonRecord,
			boardRef: unknown,
			label: string
		): Promise<{ boardId: string; wsId: string; wsSlug: string }> => {
			const explicitRefs = [field(rec, 'workspaceId', 'workspace_id')].filter(
				(value) => typeof value === 'string' && value.trim().length > 0
			);
			let explicitWsId: string | null = null;
			if (explicitRefs.length > 0) {
				explicitWsId = await findWorkspaceRef(...explicitRefs);
				if (!explicitWsId) {
					throw new MigrationValidationError(
						`${label} references unknown workspace "${asString(explicitRefs[0])}"`
					);
				}
			}
			const explicitSlug = explicitWsId ? workspaceSlugById.get(explicitWsId) ?? null : null;
			if (typeof boardRef === 'string' && boardRef.trim()) {
				if (explicitSlug) {
					const scoped = boardIdByOldId.get(scopeKey(explicitSlug, boardRef));
					if (scoped && explicitWsId) {
						processedWorkspaceSlugs.add(explicitSlug);
						return { boardId: scoped, wsId: explicitWsId, wsSlug: explicitSlug };
					}
					for (const [key] of boardIdByOldId.entries()) {
						if (key.endsWith(`\u0000${boardRef}`)) {
							const ws = key.slice(0, key.indexOf('\u0000'));
							throw new MigrationValidationError(
								`${label} workspace "${explicitSlug}" does not match referenced board workspace "${ws}"`
							);
						}
					}
				} else {
					const matches = [...boardIdByOldId.entries()].filter(([key]) =>
						key.endsWith(`\u0000${boardRef}`)
					);
					if (matches.length > 1) {
						throw new MigrationValidationError(
							`${label} references legacy board "${boardRef}" present in multiple workspaces; specify workspaceId`
						);
					}
					if (matches[0]) {
						const wsSlug = matches[0][0].slice(0, matches[0][0].indexOf('\u0000'));
						const wsId =
							workspaceIdBySlug.get(wsSlug) ?? (await findWorkspaceIdBySlug(wsSlug));
						if (!wsId) throw new MigrationValidationError(`${label} workspace not found`);
						processedWorkspaceSlugs.add(wsSlug);
						return { boardId: matches[0][1], wsId, wsSlug };
					}
				}
				if (isUuidLike(boardRef)) {
					const row = await client.query<{
						id: string;
						workspace_id: string;
						workspace_slug: string;
					}>(
						`SELECT b.id, b.workspace_id, w.slug AS workspace_slug
						 FROM kanban_boards b JOIN workspaces w ON w.id = b.workspace_id
						 WHERE b.id = $1 LIMIT 1`,
						[boardRef]
					);
					const found = row.rows[0];
					if (found) {
						if (explicitWsId && found.workspace_id !== explicitWsId) {
							throw new MigrationValidationError(
								`${label} workspace "${explicitSlug}" does not match referenced board workspace "${found.workspace_slug}"`
							);
						}
						processedWorkspaceSlugs.add(found.workspace_slug);
						return {
							boardId: found.id,
							wsId: found.workspace_id,
							wsSlug: found.workspace_slug
						};
					}
				}
			}
			throw new MigrationValidationError(
				`${label} references unknown board ${asString(boardRef)}`
			);
		};

		for (const rec of asRecords(field(backup, 'kanbanTasks', 'kanban_tasks', 'tasks'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const boardRef = field(rec, 'boardId', 'board_id');
			const { boardId, wsId, wsSlug } = await resolveBoardForTask(
				rec,
				boardRef,
				`Kanban task ${oldId ?? '(unknown)'}`
			);
			const columnKey = asString(field(rec, 'columnId', 'column_id'));
			let columnId: string | null = null;
			if (typeof boardRef === 'string') {
				columnId = idMap.get(scopeKey(wsSlug, `${boardRef}:${columnKey}`)) ?? null;
			}
			if (!columnId) {
				columnId = resolveScopedRef(wsSlug, field(rec, 'columnIdUuid', 'column_id_uuid'));
			}
			if (!columnId) {
				const colRow = await client.query<{ id: string }>(
					'SELECT id FROM kanban_columns WHERE board_id = $1 AND key = $2 LIMIT 1',
					[boardId, columnKey]
				);
				columnId = colRow.rows[0]?.id ?? null;
			}
			if (!columnId) {
				throw new MigrationValidationError(
					`Kanban task ${oldId ?? '(unknown)'} references unknown column ${columnKey}`
				);
			}

			let resolvedLinkedPageId: string | null = null;
			const linkedPageRef = field(rec, 'linkedPageId', 'linked_page_id');
			if (typeof linkedPageRef === 'string' && linkedPageRef.trim()) {
				const resolvedPage = await resolvePageInWorkspace(
					wsSlug,
					wsId,
					linkedPageRef,
					`Kanban task ${oldId ?? '(unknown)'}`
				);
				resolvedLinkedPageId = resolvedPage?.pageId ?? null;
			}
			if (!resolvedLinkedPageId) {
				const pathValue = asString(field(rec, 'linkedPagePath', 'linked_page_path'));
				if (pathValue) {
					resolvedLinkedPageId =
						pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${pathValue}`) ?? null;
				}
			}

			let linkedNoteId: string | null = null;
			const noteRef = field(rec, 'linkedNoteId', 'linked_note_id');
			if (typeof noteRef === 'string' && noteRef.trim()) {
				linkedNoteId = idMap.get(scopeKey(wsSlug, noteRef)) ?? null;
				if (!linkedNoteId) {
					for (const [key] of idMap.entries()) {
						if (key.endsWith(`\u0000${noteRef}`)) {
							const otherWs = key.slice(0, key.indexOf('\u0000'));
							if (otherWs !== wsSlug) {
								throw new MigrationValidationError(
									`Kanban task ${oldId ?? '(unknown)'} workspace "${wsSlug}" does not match referenced note workspace "${otherWs}"`
								);
							}
						}
					}
				}
				if (!linkedNoteId && isUuidLike(noteRef)) {
					const row = await client.query<{ id: string; workspace_id: string }>(
						'SELECT id, workspace_id FROM notes WHERE id = $1 LIMIT 1',
						[noteRef]
					);
					if (row.rows[0]) {
						if (row.rows[0].workspace_id !== wsId) {
							throw new MigrationValidationError(
								`Kanban task ${oldId ?? '(unknown)'} workspace "${wsSlug}" does not match referenced note workspace`
							);
						}
						linkedNoteId = row.rows[0].id;
					}
				}
			}

			const dueDate = asString(field(rec, 'dueDate', 'due_date')).trim();
			const priorityRaw = asString(field(rec, 'priority'), 'medium');
			const priority = ['low', 'medium', 'high', 'urgent'].includes(priorityRaw)
				? priorityRaw
				: 'medium';
			const now = new Date().toISOString();
			const fallbackKey = fallbackStableKey('kanban_tasks', wsId, rec);
			const row = await client.query<{ id: string }>(
				`INSERT INTO kanban_tasks (
					id, workspace_id, board_id, column_id, position, title, description,
					priority, due_date, tags, assignee_id, assignee_name, checklist,
					linked_page_id, linked_note_id, created_by, created_by_name, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19)
				 ON CONFLICT (id) DO UPDATE SET
					workspace_id = EXCLUDED.workspace_id,
					board_id = EXCLUDED.board_id,
					column_id = EXCLUDED.column_id,
					position = EXCLUDED.position,
					title = EXCLUDED.title,
					description = EXCLUDED.description,
					priority = EXCLUDED.priority,
					due_date = EXCLUDED.due_date,
					tags = EXCLUDED.tags,
					assignee_name = EXCLUDED.assignee_name,
					checklist = EXCLUDED.checklist,
					linked_page_id = EXCLUDED.linked_page_id,
					linked_note_id = EXCLUDED.linked_note_id,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(oldId ? `kanban_tasks:${wsSlug}:${oldId}` : fallbackKey),
					wsId,
					boardId,
					columnId,
					asNumber(field(rec, 'position'), 0),
					asString(field(rec, 'title'), 'Untitled Task'),
					asString(field(rec, 'description'), ''),
					priority,
					dueDate ? dueDate : null,
					JSON.stringify(asStringArray(field(rec, 'tags'))),
					resolveUserId(field(rec, 'assigneeId', 'assignee_id')),
					asString(field(rec, 'assigneeName', 'assignee_name'), ''),
					JSON.stringify(normalizeChecklist(field(rec, 'checklist', 'checklistJson', 'checklist_json'))),
					resolvedLinkedPageId,
					linkedNoteId,
					resolveUserId(field(rec, 'createdById', 'created_by_id', 'createdByUuid', 'created_by_uuid')),
					asString(field(rec, 'createdByName', 'created_by_name', 'createdBy', 'created_by'), 'Local Author'),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			remember(wsSlug, oldId, row.rows[0].id);
			incrementImport(wsSlug, 'kanban_tasks');
		}

		// 13. MCP tokens (hash only).
		for (const rec of asRecords(field(backup, 'mcpTokens', 'mcp_tokens'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const { wsId, wsSlug } = await resolveRecordWorkspace(
				rec,
				legacyWorkspaceSlug,
				`MCP token ${oldId ?? '(unknown)'}`
			);
			const userId = resolveUserId(field(rec, 'userId', 'user_id', 'ownerId', 'owner_id'));
			if (!userId) {
				throw new MigrationValidationError(
					`MCP token ${oldId ?? '(unknown)'} references unknown user`
				);
			}
			const plaintext = asString(field(rec, 'plaintextToken', 'plaintext_token', 'token'));
			const tokenHash =
				asString(field(rec, 'tokenHash', 'token_hash')) ||
				(plaintext ? createHash('sha256').update(plaintext, 'utf8').digest('hex') : '');
			if (!tokenHash) continue;
			const now = new Date().toISOString();
			const row = await client.query<{ id: string }>(
				`INSERT INTO mcp_tokens (
					id, workspace_id, user_id, owner_name, name, token_hash, key_prefix,
					key_tail, scopes, expires_at, last_used_at, is_revoked, created_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13)
				 ON CONFLICT (token_hash) DO UPDATE SET
					workspace_id = EXCLUDED.workspace_id,
					user_id = EXCLUDED.user_id,
					owner_name = EXCLUDED.owner_name,
					name = EXCLUDED.name,
					scopes = EXCLUDED.scopes,
					expires_at = EXCLUDED.expires_at,
					is_revoked = EXCLUDED.is_revoked
				 RETURNING id`,
				[
					stableUuid(oldId ? `mcp_tokens:${wsSlug}:${oldId}` : `mcp_tokens:${tokenHash}`),
					wsId,
					userId,
					asString(field(rec, 'ownerName', 'owner_name'), 'User'),
					asString(field(rec, 'name'), 'Imported Token'),
					tokenHash,
					asString(field(rec, 'keyPrefix', 'key_prefix'), tokenHash.slice(0, 8)),
					asString(field(rec, 'keyTail', 'key_tail'), tokenHash.slice(-4)),
					JSON.stringify(asStringArray(field(rec, 'scopes'))),
					asIso(field(rec, 'expiresAt', 'expires_at')),
					asNullableIso(field(rec, 'lastUsedAt', 'last_used_at')),
					asBoolean(field(rec, 'isRevoked', 'is_revoked'), false),
					asIso(field(rec, 'createdAt', 'created_at'), now)
				]
			);
			remember(wsSlug, oldId, row.rows[0].id);
			incrementImport(wsSlug, 'mcp_tokens');
		}

		// Reconciliation report is built BEFORE COMMIT so report write failures
		// and validation failures roll back the entire migration transaction.
		const tableCounts: Record<string, number> = {};
		const existingTables = await client.query<{ table_name: string }>(
			`SELECT table_name FROM information_schema.tables
			 WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
			 ORDER BY table_name`
		);
		const tableSet = new Set(existingTables.rows.map((row) => row.table_name));
		for (const table of KNOWN_TABLES) {
			if (!tableSet.has(table)) continue;
			const result = await client.query<{ count: number }>(
				`SELECT count(*)::int AS count FROM "${table}"`
			);
			tableCounts[table] = Number(result.rows[0]?.count ?? 0);
		}

		const processedSlugs = [...processedWorkspaceSlugs].sort();
		const workspaceIds = processedSlugs
			.map((slug) => workspaceIdBySlug.get(slug))
			.filter((id): id is string => Boolean(id));

		const pageChecksums: MigrationReport['pageChecksums'] = [];
		for (const sourcePage of sourcePageContents.values()) {
			const targetRow = await client.query<{ content: string }>(
				'SELECT content FROM pages WHERE id = $1 LIMIT 1',
				[sourcePage.pageId]
			);
			const targetContent = targetRow.rows[0]?.content ?? '';
			const sourceChecksum = createHash('sha256')
				.update(sourcePage.content, 'utf8')
				.digest('hex');
			const targetChecksum = createHash('sha256')
				.update(targetContent, 'utf8')
				.digest('hex');
			pageChecksums.push({
				workspaceSlug: sourcePage.workspaceSlug,
				pageId: sourcePage.pageId,
				slug: sourcePage.slug,
				checksum: sourceChecksum,
				sourceChecksum,
				targetChecksum,
				matches: sourceChecksum === targetChecksum,
				bytes: Buffer.byteLength(sourcePage.content, 'utf8')
			});
		}
		pageChecksums.sort(
			(a, b) =>
				a.workspaceSlug.localeCompare(b.workspaceSlug) || a.slug.localeCompare(b.slug)
		);

		let brokenLinks: MigrationReport['brokenLinks'] = [];
		let orphanPages: MigrationReport['orphanPages'] = [];
		if (workspaceIds.length > 0) {
			const brokenRows = await client.query<{
				source_page_id: string;
				source_slug: string;
				target_slug: string;
				workspace_slug: string;
			}>(
				`SELECT l.source_page_id, sp.slug AS source_slug, l.target_slug,
						w.slug AS workspace_slug
				 FROM page_links l
				 JOIN pages sp ON sp.id = l.source_page_id
				 JOIN workspaces w ON w.id = l.workspace_id
				 WHERE l.workspace_id = ANY($1::uuid[]) AND l.target_page_id IS NULL
				 ORDER BY w.slug, sp.slug, l.target_slug`,
				[workspaceIds]
			);
			brokenLinks = brokenRows.rows.map((row) => ({
				workspaceSlug: row.workspace_slug,
				sourcePageId: row.source_page_id,
				sourceSlug: row.source_slug,
				targetSlug: row.target_slug
			}));

			const orphanRows = await client.query<{
				id: string;
				slug: string;
				workspace_slug: string;
			}>(
				`SELECT p.id, p.slug, w.slug AS workspace_slug
				 FROM pages p
				 JOIN workspaces w ON w.id = p.workspace_id
				 WHERE p.workspace_id = ANY($1::uuid[])
				   AND NOT EXISTS (
					 SELECT 1 FROM page_links l
					 WHERE l.workspace_id = p.workspace_id
					   AND (l.source_page_id = p.id OR l.target_page_id = p.id)
				   )
				 ORDER BY w.slug, p.slug`,
				[workspaceIds]
			);
			orphanPages = orphanRows.rows.map((row) => ({
				workspaceSlug: row.workspace_slug,
				pageId: row.id,
				slug: row.slug
			}));
		}

		const workspaceCounts = processedSlugs.map((workspaceSlug) => ({
			workspaceSlug,
			counts: { ...(importedCountsByWorkspace.get(workspaceSlug) ?? {}) }
		}));

		const report: MigrationReport = {
			inputPath: options.inputPath ? path.resolve(options.inputPath) : null,
			dryRun: Boolean(options.dryRun),
			workspaceSlugs: processedSlugs,
			mappedIdCount: globalIdMap.size + idMap.size,
			tableCounts,
			workspaceCounts,
			pageChecksums,
			checksumMismatches: pageChecksums.filter((item) => !item.matches).length,
			brokenLinks,
			brokenLinkCount: brokenLinks.length,
			orphanPages,
			orphanPageCount: orphanPages.length
		};

		if (options.reportPath) {
			const resolvedReportPath = path.resolve(options.reportPath);
			// Write report before COMMIT: a failure throws and rolls back the DB work.
			await writeFile(resolvedReportPath, JSON.stringify(report, null, 2), 'utf8');
		}

		if (options.dryRun) {
			await client.query('ROLLBACK');
			return report;
		}

		await client.query('COMMIT');
		return report;
	} catch (error) {
		try {
			await client.query('ROLLBACK');
		} catch {
			// Preserve the original error.
		}
		throw error;
	} finally {
		client.release();
		if (ownsPool) await pool.end();
	}
}

export interface CliOptions {
	help: boolean;
	inputPath?: string;
	reportPath?: string;
	databaseUrl?: string;
	sampleSize?: number;
	dryRun: boolean;
	yes: boolean;
	allowNonTestDb: boolean;
}

export function parseArgs(argv: string[]): CliOptions {
	const options: CliOptions = {
		help: false,
		dryRun: false,
		yes: false,
		allowNonTestDb: false
	};
	const requireValue = (index: number, flag: string): string => {
		const value = argv[index];
		if (value === undefined || value.startsWith('-')) {
			throw new Error(`Option ${flag} requires a value`);
		}
		return value;
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--help' || arg === '-h') options.help = true;
		else if (arg === '--dry-run') options.dryRun = true;
		else if (arg === '--yes' || arg === '-y') options.yes = true;
		else if (arg === '--allow-non-test-db') options.allowNonTestDb = true;
		else if (arg === '--input' || arg === '-i') {
			options.inputPath = requireValue(++i, arg);
		} else if (arg === '--report' || arg === '-r') {
			options.reportPath = requireValue(++i, arg);
		} else if (arg === '--database-url') {
			options.databaseUrl = requireValue(++i, arg);
		} else if (arg === '--sample-size') {
			const raw = requireValue(++i, arg);
			const parsed = Number(raw);
			if (!Number.isFinite(parsed) || parsed <= 0 || !Number.isInteger(parsed)) {
				throw new Error('Option --sample-size must be a positive integer');
			}
			options.sampleSize = parsed;
		} else if (!arg.startsWith('-') && !options.inputPath) {
			options.inputPath = arg;
		} else {
			throw new Error(`Unknown or unexpected argument: ${arg}`);
		}
	}
	return options;
}

export function databaseNameFromUrl(databaseUrl: string): string {
	try {
		return decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\/+/, ''));
	} catch {
		throw new Error('Invalid PostgreSQL DATABASE_URL');
	}
}

export function assertDatabaseTargetAllowed(
	databaseUrl: string,
	options: Pick<CliOptions, 'allowNonTestDb' | 'yes'>,
	source: 'flag' | 'env' | 'dotenv'
): void {
	const name = databaseNameFromUrl(databaseUrl);
	if (/test/i.test(name)) return;
	if (!options.allowNonTestDb || !options.yes) {
		throw new Error(
			`Refusing to target non-test database "${name || '(unknown)'}"; pass --allow-non-test-db and --yes to confirm`
		);
	}
	if (source === 'dotenv') {
		throw new Error(
			`Refusing to auto-use non-test database "${name}" from .env; pass --database-url explicitly`
		);
	}
}

function printHelp(): void {
	console.log(`Usage: node --experimental-strip-types scripts/migrate-surreal-to-pg.ts --input <backup.json> [options]

Options:
  -i, --input <path>         SurrealDB backup/export JSON (required)
  -r, --report <path>        Write reconciliation report JSON to file
      --database-url <url>   PostgreSQL URL (defaults to DATABASE_URL; .env only for test DBs)
      --sample-size <n>      Accepted for compatibility (report checks all pages)
      --dry-run              Run validation/report inside a rolled-back transaction (no writes)
      --yes, -y              Confirm real database writes
      --allow-non-test-db    Allow a non-test DB together with --yes (never from .env)
  -h, --help                 Show this help
`);
}

async function main(): Promise<void> {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		printHelp();
		return;
	}
	if (!options.inputPath) {
		printHelp();
		process.exitCode = 1;
		return;
	}
	if (!options.dryRun && !options.yes) {
		throw new Error('Refusing to modify the database without --yes (use --dry-run to preview)');
	}

	let databaseUrl = options.databaseUrl?.trim();
	let source: 'flag' | 'env' | 'dotenv' = 'flag';
	if (!databaseUrl) {
		const envUrl = process.env.DATABASE_URL?.trim();
		if (envUrl) {
			databaseUrl = envUrl;
			source = 'env';
		} else {
			try {
				process.loadEnvFile('.env');
			} catch {
				// No .env file; report missing URL below.
			}
			const dotEnvUrl = process.env.DATABASE_URL?.trim();
			if (dotEnvUrl) {
				databaseUrl = dotEnvUrl;
				source = 'dotenv';
			}
		}
	}
	if (!databaseUrl) {
		throw new Error('DATABASE_URL is required (pass --database-url or set DATABASE_URL)');
	}
	assertDatabaseTargetAllowed(databaseUrl, options, source);

	const report = await migrateSurrealToPg({
		inputPath: options.inputPath,
		reportPath: options.reportPath,
		databaseUrl,
		sampleSize: options.sampleSize,
		dryRun: options.dryRun,
		allowNonTestDb: options.allowNonTestDb
	});
	console.log(JSON.stringify(report, null, 2));
}

const isMainModule =
	Boolean(process.argv[1]) &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	});
}
