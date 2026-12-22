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
	workspaceSlugs: string[];
	mappedIdCount: number;
	tableCounts: Record<string, number>;
	pageChecksums: Array<{
		pageId: string;
		slug: string;
		checksum: string;
		bytes: number;
	}>;
	orphanLinks: number;
}

export interface MigrateOptions {
	inputPath?: string;
	input?: unknown;
	databaseUrl?: string;
	pool?: PgPool;
	sampleSize?: number;
	reportPath?: string;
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

/** Deterministic UUID v5-shaped ID derived from the legacy Surreal identifier. */
export function stableUuid(key: string): string {
	const hex = createHash('sha256').update(`lolobase-surreal-to-pg:${key}`).digest('hex');
	const variant = ((parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
	return [
		hex.slice(0, 8),
		hex.slice(8, 12),
		`5${hex.slice(13, 16)}`,
		`${variant}${hex.slice(17, 20)}`,
		hex.slice(20, 32)
	].join('-');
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

	let databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL?.trim();
	if (!databaseUrl && !options.pool) {
		try {
			process.loadEnvFile('.env');
		} catch {
			// Ignore missing .env; fail with a clear message below.
		}
		databaseUrl = process.env.DATABASE_URL?.trim();
	}
	if (!databaseUrl && !options.pool) {
		throw new Error('DATABASE_URL is required (pass --database-url or set it in env/.env)');
	}

	const ownsPool = !options.pool;
	const pool = options.pool ?? new Pool({ connectionString: databaseUrl });
	const client = await pool.connect();
	const idMap = new Map<string, string>();
	const workspaceIdBySlug = new Map<string, string>();
	const workspaceSlugById = new Map<string, string>();
	const roleIdBySlug = new Map<string, string>();
	const pageIdByWorkspaceSlug = new Map<string, string>();
	const pageSlugByOldId = new Map<string, { workspaceSlug: string; slug: string }>();
	const processedWorkspaceSlugs = new Set<string>();

	const remember = (key: string | undefined, id: string): void => {
		if (key) idMap.set(key, id);
	};

	const resolveRef = (...refs: unknown[]): string | null => {
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const mapped = idMap.get(ref);
			if (mapped) return mapped;
			if (isUuidLike(ref)) return ref;
		}
		return null;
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

	const upsertWorkspace = async (
		slug: string,
		record: JsonRecord,
		oldId?: string
	): Promise<string> => {
		const id = stableUuid(`workspaces:${oldId ?? slug}`);
		const now = new Date().toISOString();
		const row = await client.query<{ id: string }>(
			`INSERT INTO workspaces (
				id, slug, name, description, icon, home_path,
				show_drafts_in_sidebar, require_approval_for_edits, is_default,
				created_at, updated_at
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
			ON CONFLICT (slug) DO UPDATE SET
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
				asIso(field(record, 'updatedAt', 'updated_at'), now)
			]
		);
		const actualId = row.rows[0].id;
		workspaceIdBySlug.set(slug, actualId);
		workspaceSlugById.set(actualId, slug);
		processedWorkspaceSlugs.add(slug);
		if (oldId) remember(oldId, actualId);
		return actualId;
	};

	const resolveWorkspace = async (...refs: unknown[]): Promise<string> => {
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const mapped = idMap.get(ref);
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

	const resolveRoleIdBySlug = async (slug: string): Promise<string | null> => {
		const cached = roleIdBySlug.get(slug);
		if (cached) return cached;
		const row = await client.query<{ id: string }>(
			'SELECT id FROM roles WHERE slug = $1 LIMIT 1',
			[slug]
		);
		const id = row.rows[0]?.id ?? null;
		if (id) roleIdBySlug.set(slug, id);
		return id;
	};

	const resolveUserId = (...refs: unknown[]): string | null => {
		for (const ref of refs) {
			if (typeof ref !== 'string' || !ref.trim()) continue;
			const mapped = idMap.get(ref);
			if (mapped) return mapped;
			if (isUuidLike(ref)) return ref;
		}
		return null;
	};

	try {
		await client.query('BEGIN');

		// 1. Workspaces (and legacy settings payload).
		for (const rec of asRecords(field(backup, 'workspaces'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const slug = asString(field(rec, 'slug'), oldId?.slice(oldId.indexOf(':') + 1) || '');
			if (!slug) continue;
			await upsertWorkspace(slug, rec, oldId);
		}

		const legacyWorkspaceSlug = asString(field(backup, 'workspaceSlug', 'workspace_slug'), 'default');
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
			let workspaceUuid: string | null = null;
			if (workspaceRef) workspaceUuid = await resolveWorkspace(workspaceRef);
			const now = new Date().toISOString();
			const row = await client.query<{ id: string }>(
				`INSERT INTO roles (
					id, workspace_id, slug, name, description, permissions, page_rules, is_system, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)
				 ON CONFLICT (slug) DO UPDATE SET
					workspace_id = EXCLUDED.workspace_id,
					name = EXCLUDED.name,
					description = EXCLUDED.description,
					permissions = EXCLUDED.permissions,
					page_rules = EXCLUDED.page_rules,
					is_system = EXCLUDED.is_system,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(`roles:${oldId ?? slug}`),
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
			const actualId = row.rows[0].id;
			roleIdBySlug.set(slug, actualId);
			remember(oldId, actualId);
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
					password_hash = COALESCE(NULLIF(EXCLUDED.password_hash, ''), users.password_hash),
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
			remember(oldId, actualId);

			// Auto-add the imported user to their workspace (or legacy workspace) with role_id.
			const userWorkspace = await resolveWorkspace(
				field(rec, 'workspaceId', 'workspace_id'),
				legacyWorkspaceSlug
			);
			const roleSlug = asString(field(rec, 'role'), 'editor');
			let roleId = roleIdBySlug.get(roleSlug) ?? (await resolveRoleIdBySlug(roleSlug));
			if (!roleId) roleId = (await resolveRoleIdBySlug('viewer')) ?? null;
			await client.query(
				`INSERT INTO workspace_members (id, workspace_id, user_id, role_id, joined_at, created_at, updated_at)
				 VALUES ($1,$2,$3,$4,$5,$5,$5)
				 ON CONFLICT (workspace_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id, updated_at = EXCLUDED.updated_at`,
				[stableUuid(`workspace_members:${userWorkspace}:${actualId}`), userWorkspace, actualId, roleId, now]
			);
		}

		for (const rec of asRecords(field(backup, 'workspaceMembers', 'workspace_members'))) {
			const wsId = await resolveWorkspace(
				field(rec, 'workspaceId', 'workspace_id'),
				legacyWorkspaceSlug
			);
			const userId = resolveUserId(field(rec, 'userId', 'user_id'));
			if (!userId) continue;
			const roleRef = field(rec, 'roleId', 'role_id', 'roleSlug', 'role_slug', 'role');
			let roleId = resolveRef(roleRef);
			if (!roleId && typeof roleRef === 'string') {
				roleId = roleIdBySlug.get(roleRef) ?? (await resolveRoleIdBySlug(roleRef));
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
		}

		// 3. Folders.
		for (const rec of asRecords(field(backup, 'folders'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const folderPath = asString(field(rec, 'path', 'folderPath', 'folder_path'));
			const wsId = await resolveWorkspace(field(rec, 'workspaceId', 'workspace_id'), legacyWorkspaceSlug);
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
			remember(oldId, row.rows[0].id);
		}

		// 4. Pages (+ normalized tags).
		const pageRecords = asRecords(field(backup, 'pages'));
		for (const rec of pageRecords) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const wsId = await resolveWorkspace(field(rec, 'workspaceId', 'workspace_id'), legacyWorkspaceSlug);
			const wsSlug = workspaceSlugById.get(wsId) ?? legacyWorkspaceSlug;
			const slug = asString(field(rec, 'slug', 'path')).trim();
			if (!slug) continue;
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
					asString(field(rec, 'content'), ''),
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
			pageIdByWorkspaceSlug.set(`${wsSlug}\u0000${slug}`, pageId);
			if (oldId) {
				remember(oldId, pageId);
				pageSlugByOldId.set(oldId, { workspaceSlug: wsSlug, slug });
			}
			for (const tag of tags) {
				const tagId = await upsertTag(wsId, tag);
				if (!tagId) continue;
				await client.query(
					`INSERT INTO page_tags (workspace_id, page_id, tag_id, created_at)
					 VALUES ($1,$2,$3,$4)
					 ON CONFLICT (page_id, tag_id) DO NOTHING`,
					[wsId, pageId, tagId, now]
				);
			}
		}

		// 5. Page versions.
		for (const rec of asRecords(field(backup, 'versions', 'pageVersions', 'page_versions'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const pageRef = field(rec, 'pageId', 'page_id');
			const pageUuid = resolveRef(pageRef);
			if (!pageUuid) throw new Error(`Version ${oldId ?? '(unknown)'} references unknown page ${asString(pageRef)}`);
			const pageMeta = pageSlugByOldId.get(asString(pageRef));
			const wsId = await resolveWorkspace(
				field(rec, 'workspaceId', 'workspace_id'),
				pageMeta?.workspaceSlug,
				legacyWorkspaceSlug
			);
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
			remember(oldId, row.rows[0].id);
		}

		// 6. Links (from pages.outboundTargets + optional explicit links array).
		const addLink = async (
			wsId: string,
			wsSlug: string,
			sourcePageId: string,
			sourceSlug: string,
			targetSlug: string,
			linkText: string | null = null,
			createdAt = new Date().toISOString()
		): Promise<void> => {
			if (!targetSlug || targetSlug === sourceSlug) return;
			const targetPageId = pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${targetSlug}`) ?? null;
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
		};

		for (const rec of pageRecords) {
			const oldPageId = asString(field(rec, 'id'));
			const pageMeta = pageSlugByOldId.get(oldPageId);
			if (!pageMeta) continue;
			const sourcePageId = idMap.get(oldPageId);
			if (!sourcePageId) continue;
			const wsId = await resolveWorkspace(pageMeta.workspaceSlug);
			const targets = asStringArray(field(rec, 'outboundTargets', 'outbound_targets'));
			const createdAt = asIso(field(rec, 'createdAt', 'created_at'));
			for (const target of targets) {
				await addLink(wsId, pageMeta.workspaceSlug, sourcePageId, pageMeta.slug, target, target, createdAt);
			}
		}

		for (const rec of asRecords(field(backup, 'links', 'pageLinks', 'page_links'))) {
			const sourceRef = field(rec, 'sourcePageId', 'source_page_id', 'sourceId', 'source_id', 'from');
			const sourcePageId = resolveRef(sourceRef);
			if (!sourcePageId) {
				throw new Error(`Link references unknown source page ${asString(sourceRef)}`);
			}
			let meta = pageSlugByOldId.get(asString(sourceRef));
			if (!meta) {
				const refSlug = asString(field(rec, 'workspaceSlug', 'workspace_slug'), legacyWorkspaceSlug);
				const sourceSlug = asString(field(rec, 'sourceSlug', 'source_slug', 'sourcePath', 'source_path'));
				meta = { workspaceSlug: refSlug, slug: sourceSlug };
			}
			const wsId = await resolveWorkspace(meta.workspaceSlug);
			const targetRef = field(rec, 'targetPageId', 'target_page_id', 'targetId', 'target_id', 'to');
			const targetPageId = resolveRef(targetRef);
			let targetSlug = asString(field(rec, 'targetSlug', 'target_slug', 'targetPath', 'target_path'));
			if (!targetSlug && targetPageId) {
				for (const [key, id] of pageIdByWorkspaceSlug) {
					if (id === targetPageId && key.startsWith(`${meta.workspaceSlug}\u0000`)) {
						targetSlug = key.slice(meta.workspaceSlug.length + 1);
						break;
					}
				}
			}
			if (!targetSlug) {
				const targetMeta = pageSlugByOldId.get(asString(targetRef));
				targetSlug = targetMeta?.slug ?? '';
			}
			if (!targetSlug) continue;
			await addLink(
				wsId,
				meta.workspaceSlug,
				sourcePageId,
				meta.slug,
				targetSlug,
				asString(field(rec, 'linkText', 'link_text'), targetSlug),
				asIso(field(rec, 'createdAt', 'created_at'))
			);
		}

		// 7. Comments (two-pass for parent replies).
		const commentParentUpdates: Array<{ commentId: string; parentRef: string }> = [];
		for (const rec of asRecords(field(backup, 'comments'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const pageRef = field(rec, 'pageId', 'page_id');
			let pageUuid = resolveRef(pageRef);
			let pageMeta = pageSlugByOldId.get(asString(pageRef));
			if (!pageUuid && typeof pageRef === 'string') {
				const candidateSlug = pageRef;
				for (const wsSlug of [legacyWorkspaceSlug, ...processedWorkspaceSlugs]) {
					const found = pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${candidateSlug}`);
					if (found) {
						pageUuid = found;
						pageMeta = { workspaceSlug: wsSlug, slug: candidateSlug };
						break;
					}
				}
			}
			if (!pageUuid) {
				throw new Error(`Comment ${oldId ?? '(unknown)'} references unknown page ${asString(pageRef)}`);
			}
			const wsId = await resolveWorkspace(
				field(rec, 'workspaceId', 'workspace_id'),
				pageMeta?.workspaceSlug,
				legacyWorkspaceSlug
			);
			const wsSlug = workspaceSlugById.get(wsId) ?? legacyWorkspaceSlug;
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
					stableUuid(`comments:${oldId ?? `${wsSlug}:${pageUuid}:${asString(field(rec, 'body'))}`}`),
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
			remember(oldId, actualId);
			const parentRef = asString(field(rec, 'parentId', 'parent_id'));
			if (parentRef) commentParentUpdates.push({ commentId: actualId, parentRef });
		}
		for (const update of commentParentUpdates) {
			const parentId = idMap.get(update.parentRef);
			if (!parentId) continue;
			await client.query('UPDATE comments SET parent_id = $1 WHERE id = $2', [
				parentId,
				update.commentId
			]);
		}

		// 8. Approvals.
		for (const rec of asRecords(field(backup, 'approvals'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const pageRef = field(rec, 'pageId', 'page_id');
			const pageUuid = resolveRef(pageRef);
			const pageMeta = pageSlugByOldId.get(asString(pageRef));
			const wsId = await resolveWorkspace(
				field(rec, 'workspaceId', 'workspace_id'),
				pageMeta?.workspaceSlug,
				legacyWorkspaceSlug
			);
			const wsSlug = workspaceSlugById.get(wsId) ?? legacyWorkspaceSlug;
			const proposedStatus = asString(
				field(rec, 'proposedStatus', 'proposed_status', 'proposedPublishState', 'proposed_publish_state'),
				'published'
			);
			const statusRaw = asString(field(rec, 'status'), 'pending');
			const status = ['pending', 'approved', 'rejected'].includes(statusRaw) ? statusRaw : 'pending';
			const now = new Date().toISOString();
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
					stableUuid(`approvals:${oldId ?? `${wsSlug}:${asString(field(rec, 'pagePath', 'page_slug'))}:${now}`}`),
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
			remember(oldId, row.rows[0].id);
		}

		// 9. Assets.
		for (const rec of asRecords(field(backup, 'assets'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const wsId = await resolveWorkspace(field(rec, 'workspaceId', 'workspace_id'), legacyWorkspaceSlug);
			const storedName = asString(field(rec, 'storedName', 'stored_name'));
			if (!storedName) continue;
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
					stableUuid(`assets:${oldId ?? storedName}`),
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
			remember(oldId, row.rows[0].id);
		}

		// 10. Drawings.
		for (const rec of asRecords(field(backup, 'drawings'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const wsId = await resolveWorkspace(field(rec, 'workspaceId', 'workspace_id'), legacyWorkspaceSlug);
			const canvasData = normalizeCanvasData(rec);
			const elements = Array.isArray(field(canvasData, 'elements')) ? (field(canvasData, 'elements') as unknown[]) : [];
			const now = new Date().toISOString();
			const row = await client.query<{ id: string }>(
				`INSERT INTO drawings (
					id, workspace_id, title, description, canvas_data, element_count,
					created_by, created_by_name, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10)
				 ON CONFLICT (id) DO UPDATE SET
					title = EXCLUDED.title,
					description = EXCLUDED.description,
					canvas_data = EXCLUDED.canvas_data,
					element_count = EXCLUDED.element_count,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(`drawings:${oldId ?? `${wsId}:${asString(field(rec, 'title'))}:${now}`}`),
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
			remember(oldId, row.rows[0].id);
		}

		// 11. Notes.
		for (const rec of asRecords(field(backup, 'notes'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const wsId = await resolveWorkspace(field(rec, 'workspaceId', 'workspace_id'), legacyWorkspaceSlug);
			const wsSlug = workspaceSlugById.get(wsId) ?? legacyWorkspaceSlug;
			const linkedPageRef = field(rec, 'linkedPageId', 'linked_page_id');
			let linkedPageId = resolveRef(linkedPageRef);
			if (!linkedPageId) {
				const linkedPath = asString(field(rec, 'linkedPagePath', 'linked_page_path'));
				if (linkedPath) linkedPageId = pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${linkedPath}`) ?? null;
			}
			const dailyDate = asString(field(rec, 'dailyDate', 'daily_date')).trim();
			const color = asString(field(rec, 'color'), 'default');
			const now = new Date().toISOString();
			const row = await client.query<{ id: string }>(
				`INSERT INTO notes (
					id, workspace_id, title, content, tags, color, is_pinned, is_archived,
					is_daily, daily_date, linked_page_id, author_id, author_name, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
				 ON CONFLICT (id) DO UPDATE SET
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
					stableUuid(`notes:${oldId ?? `${wsId}:${asString(field(rec, 'title'))}:${now}`}`),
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
			remember(oldId, row.rows[0].id);
		}

		// 12. Kanban boards, columns, and tasks.
		const boardIdByOldId = new Map<string, string>();
		for (const rec of asRecords(field(backup, 'kanbanBoards', 'kanban_boards', 'boards'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const wsId = await resolveWorkspace(field(rec, 'workspaceId', 'workspace_id'), legacyWorkspaceSlug);
			const now = new Date().toISOString();
			const boardRow = await client.query<{ id: string }>(
				`INSERT INTO kanban_boards (
					id, workspace_id, title, description, icon, is_default,
					created_by, created_by_name, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
				 ON CONFLICT (id) DO UPDATE SET
					title = EXCLUDED.title,
					description = EXCLUDED.description,
					icon = EXCLUDED.icon,
					is_default = EXCLUDED.is_default,
					updated_at = EXCLUDED.updated_at
				 RETURNING id`,
				[
					stableUuid(`kanban_boards:${oldId ?? `${wsId}:${asString(field(rec, 'title'))}:${now}`}`),
					wsId,
					asString(field(rec, 'title'), 'Untitled Board'),
					asString(field(rec, 'description'), ''),
					asString(field(rec, 'icon'), '📋'),
					asBoolean(field(rec, 'isDefault', 'is_default'), false),
					resolveUserId(field(rec, 'createdById', 'created_by_id', 'createdByUuid', 'created_by_uuid')),
					asString(field(rec, 'createdByName', 'created_by_name', 'createdBy', 'created_by'), 'Local Author'),
					asIso(field(rec, 'createdAt', 'created_at'), now),
					asIso(field(rec, 'updatedAt', 'updated_at'), now)
				]
			);
			const boardId = boardRow.rows[0].id;
			if (oldId) {
				remember(oldId, boardId);
				boardIdByOldId.set(oldId, boardId);
			}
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
				remember(
					oldId && asString(field(column, 'id')) ? `${oldId}:${asString(field(column, 'id'))}` : undefined,
					columnRow.rows[0].id
				);
			}
		}

		for (const rec of asRecords(field(backup, 'kanbanTasks', 'kanban_tasks', 'tasks'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const boardRef = field(rec, 'boardId', 'board_id');
			let boardId = boardIdByOldId.get(asString(boardRef)) ?? resolveRef(boardRef);
			if (!boardId) {
				const boardMeta = asString(boardRef);
				throw new Error(`Kanban task ${oldId ?? '(unknown)'} references unknown board ${boardMeta}`);
			}
			const wsId = await resolveWorkspace(field(rec, 'workspaceId', 'workspace_id'), legacyWorkspaceSlug);
			const columnKey = asString(field(rec, 'columnId', 'column_id'));
			let columnId = idMap.get(`${asString(boardRef)}:${columnKey}`) ?? resolveRef(field(rec, 'columnIdUuid', 'column_id_uuid'));
			if (!columnId) {
				const colRow = await client.query<{ id: string }>(
					'SELECT id FROM kanban_columns WHERE board_id = $1 AND key = $2 LIMIT 1',
					[boardId, columnKey]
				);
				columnId = colRow.rows[0]?.id ?? null;
			}
			if (!columnId) {
				throw new Error(`Kanban task ${oldId ?? '(unknown)'} references unknown column ${columnKey}`);
			}
			let resolvedLinkedPageId = resolveRef(field(rec, 'linkedPageId', 'linked_page_id'));
			if (!resolvedLinkedPageId) {
				const pathValue = asString(field(rec, 'linkedPagePath', 'linked_page_path'));
				if (pathValue) {
					const wsSlug = workspaceSlugById.get(wsId) ?? legacyWorkspaceSlug;
					resolvedLinkedPageId = pageIdByWorkspaceSlug.get(`${wsSlug}\u0000${pathValue}`) ?? null;
				}
			}
			let linkedNoteId = resolveRef(field(rec, 'linkedNoteId', 'linked_note_id'));
			if (!linkedNoteId) {
				const noteRef = asString(field(rec, 'linkedNoteId', 'linked_note_id'));
				if (noteRef) linkedNoteId = idMap.get(noteRef) ?? null;
			}
			const dueDate = asString(field(rec, 'dueDate', 'due_date')).trim();
			const priorityRaw = asString(field(rec, 'priority'), 'medium');
			const priority = ['low', 'medium', 'high', 'urgent'].includes(priorityRaw)
				? priorityRaw
				: 'medium';
			const now = new Date().toISOString();
			const row = await client.query<{ id: string }>(
				`INSERT INTO kanban_tasks (
					id, workspace_id, board_id, column_id, position, title, description,
					priority, due_date, tags, assignee_id, assignee_name, checklist,
					linked_page_id, linked_note_id, created_by, created_by_name, created_at, updated_at
				 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19)
				 ON CONFLICT (id) DO UPDATE SET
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
					stableUuid(`kanban_tasks:${oldId ?? `${boardId}:${columnId}:${asString(field(rec, 'title'))}:${now}`}`),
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
			remember(oldId, row.rows[0].id);
		}

		// 13. MCP tokens (hash only).
		for (const rec of asRecords(field(backup, 'mcpTokens', 'mcp_tokens'))) {
			const oldId = asString(field(rec, 'id')) || undefined;
			const wsId = await resolveWorkspace(field(rec, 'workspaceId', 'workspace_id'), legacyWorkspaceSlug);
			const userId = resolveUserId(field(rec, 'userId', 'user_id', 'ownerId', 'owner_id'));
			if (!userId) {
				throw new Error(`MCP token ${oldId ?? '(unknown)'} references unknown user`);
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
					stableUuid(`mcp_tokens:${oldId ?? tokenHash}`),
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
			remember(oldId, row.rows[0].id);
		}

		await client.query('COMMIT');

		// Reconciliation report.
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

		const workspaceIds = [...workspaceIdBySlug.values()];
		const sampleSize = Math.min(Math.max(Math.trunc(options.sampleSize ?? 5), 1), 50);
		let pageChecksums: MigrationReport['pageChecksums'] = [];
		if (workspaceIds.length > 0) {
			const sampleRows = await client.query<{ id: string; slug: string; content: string }>(
				`SELECT id, slug, content FROM pages
				 WHERE workspace_id = ANY($1::uuid[])
				 ORDER BY random() LIMIT $2`,
				[workspaceIds, sampleSize]
			);
			pageChecksums = sampleRows.rows.map((row) => ({
				pageId: row.id,
				slug: row.slug,
				checksum: createHash('sha256').update(row.content ?? '', 'utf8').digest('hex'),
				bytes: Buffer.byteLength(row.content ?? '', 'utf8')
			}));
		}

		let orphanLinks = 0;
		if (workspaceIds.length > 0) {
			const orphanRow = await client.query<{ count: number }>(
				`SELECT count(*)::int AS count FROM page_links
				 WHERE workspace_id = ANY($1::uuid[]) AND target_page_id IS NULL`,
				[workspaceIds]
			);
			orphanLinks = Number(orphanRow.rows[0]?.count ?? 0);
		}

		const report: MigrationReport = {
			inputPath: options.inputPath ? path.resolve(options.inputPath) : null,
			workspaceSlugs: [...processedWorkspaceSlugs].sort(),
			mappedIdCount: idMap.size,
			tableCounts,
			pageChecksums,
			orphanLinks
		};
		if (options.reportPath) {
			await writeFile(options.reportPath, JSON.stringify(report, null, 2), 'utf8');
		}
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

interface CliOptions {
	help: boolean;
	inputPath?: string;
	reportPath?: string;
	databaseUrl?: string;
	sampleSize?: number;
}

function parseArgs(argv: string[]): CliOptions {
	const options: CliOptions = { help: false };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--help' || arg === '-h') options.help = true;
		else if (arg === '--input' || arg === '-i') options.inputPath = argv[++i];
		else if (arg === '--report' || arg === '-r') options.reportPath = argv[++i];
		else if (arg === '--database-url') options.databaseUrl = argv[++i];
		else if (arg === '--sample-size') options.sampleSize = Number(argv[++i]);
		else if (!arg.startsWith('-') && !options.inputPath) options.inputPath = arg;
	}
	return options;
}

function printHelp(): void {
	console.log(`Usage: node --experimental-strip-types scripts/migrate-surreal-to-pg.ts --input <backup.json> [options]

Options:
  -i, --input <path>         SurrealDB backup/export JSON (required)
  -r, --report <path>        Write reconciliation report JSON to file
      --database-url <url>   PostgreSQL URL (defaults to DATABASE_URL / .env)
      --sample-size <n>      Random page content checksum sample size (default 5)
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
	const report = await migrateSurrealToPg({
		inputPath: options.inputPath,
		reportPath: options.reportPath,
		databaseUrl: options.databaseUrl,
		sampleSize: options.sampleSize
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
