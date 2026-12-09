import type { Surreal } from 'surrealdb';
import { extractInternalLinks } from '../../domain/page/page-links.js';
import { SYSTEM_ROLE_SEEDS } from '../../domain/rbac/rbac.policy.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { getRawDb, isDbBootstrapped, markDbBootstrapped, runQuery } from './client.js';
import { toIdString, toRecordId } from './record-id.js';
import { WIKI_SCHEMA_SURQL } from './schema.js';
import { INITIAL_SEED_PAGES } from './seed-data.js';

let bootstrapInFlight: Promise<void> | null = null;

async function backfillLegacyWorkspaceIds(db: Surreal): Promise<void> {
	await runQuery(
		db,
		`UPDATE page SET workspace_id = $ws WHERE workspace_id IS NONE OR workspace_id = '';
		 UPDATE page_version SET workspace_id = $ws WHERE workspace_id IS NONE OR workspace_id = '';
		 UPDATE asset SET workspace_id = $ws WHERE workspace_id IS NONE OR workspace_id = '';`,
		{ ws: DEFAULT_WORKSPACE_SLUG }
	);
}

async function ensureDefaultWorkspace(db: Surreal): Promise<void> {
	const [existing] = await runQuery<[Array<{ id: unknown; name?: string }>]>(
		db,
		'SELECT id, name FROM workspace WHERE slug = $slug LIMIT 1;',
		{ slug: DEFAULT_WORKSPACE_SLUG }
	);
	if (existing && existing.length > 0) {
		const currentName = existing[0].name;
		if (currentName === 'Wiki KB' || currentName === 'Local Wiki KB') {
			await runQuery(db, 'UPDATE $id SET name = $name, updated_at = $now;', {
				id: existing[0].id,
				name: 'Lolobase',
				now: new Date().toISOString()
			});
		}
		return;
	}

	const [legacySettings] = await runQuery<
		[
			Array<{
				site_title?: string;
				site_description?: string;
				home_path?: string;
				show_drafts_in_sidebar?: boolean;
			}>
		]
	>(db, 'SELECT * FROM workspace_settings:default LIMIT 1;');

	const legacy = legacySettings?.[0];
	const now = new Date().toISOString();
	const legacyTitle =
		legacy?.site_title && legacy.site_title !== 'Wiki KB' && legacy.site_title !== 'Local Wiki KB'
			? legacy.site_title
			: '';

	await runQuery(
		db,
		`CREATE workspace SET
			slug = $slug,
			name = $name,
			description = $description,
			icon = '📚',
			home_path = $homePath,
			show_drafts_in_sidebar = $showDrafts,
			is_default = true,
			created_at = $now,
			updated_at = $now;`,
		{
			slug: DEFAULT_WORKSPACE_SLUG,
			name: legacyTitle || 'Lolobase',
			description: legacy?.site_description || 'Local-first SvelteKit + SurrealDB Knowledge Base',
			homePath: legacy?.home_path || 'home',
			showDrafts: legacy?.show_drafts_in_sidebar ?? true,
			now
		}
	);
}

async function seedInitialPagesIfEmpty(db: Surreal): Promise<void> {
	const [pages] = await runQuery<[Array<{ id: unknown }>]>(
		db,
		'SELECT id FROM page WHERE workspace_id = $ws LIMIT 1;',
		{ ws: DEFAULT_WORKSPACE_SLUG }
	);
	if (pages && pages.length > 0) return;

	const createdByPath = new Map<string, string>();
	const now = new Date().toISOString();

	for (const seed of INITIAL_SEED_PAGES) {
		const outboundTargets = extractInternalLinks(seed.content);
		const [created] = await runQuery<[Array<{ id: unknown }>]>(
			db,
			`CREATE page SET
				workspace_id = $ws,
				path = $path,
				title = $title,
				description = $description,
				icon = $icon,
				content = $content,
				tags = $tags,
				publish_state = 'published',
				is_pinned = $isPinned,
				is_locked = false,
				outbound_targets = $outboundTargets,
				created_at = $now,
				updated_at = $now
			RETURN AFTER;`,
			{
				ws: DEFAULT_WORKSPACE_SLUG,
				path: seed.path,
				title: seed.title,
				description: seed.description,
				icon: seed.icon,
				content: seed.content,
				tags: seed.tags,
				isPinned: seed.isPinned,
				outboundTargets,
				now
			}
		);

		const pageId = toIdString(created?.[0]?.id);
		if (!pageId) continue;
		createdByPath.set(seed.path, pageId);

		await runQuery(
			db,
			`CREATE page_version SET
				workspace_id = $ws,
				page_id = $pageId,
				version_number = 1,
				action = 'created',
				path = $path,
				title = $title,
				description = $description,
				content = $content,
				tags = $tags,
				reason = 'Initial seed',
				created_at = $now;`,
			{
				ws: DEFAULT_WORKSPACE_SLUG,
				pageId,
				path: seed.path,
				title: seed.title,
				description: seed.description,
				content: seed.content,
				tags: seed.tags,
				now
			}
		);
	}

	for (const seed of INITIAL_SEED_PAGES) {
		const fromId = createdByPath.get(seed.path);
		if (!fromId) continue;
		const targets = extractInternalLinks(seed.content);
		for (const targetPath of targets) {
			const toId = createdByPath.get(targetPath);
			if (!toId || toId === fromId) continue;
			await runQuery(db, 'RELATE $from->links_to->$to;', {
				from: toRecordId(fromId),
				to: toRecordId(toId)
			});
		}
	}
}

async function ensureSystemRoles(db: Surreal): Promise<void> {
	const now = new Date().toISOString();
	for (const seed of SYSTEM_ROLE_SEEDS) {
		const [existing] = await runQuery<[Array<{ id: unknown; permissions?: string[] }>]>(
			db,
			'SELECT id, permissions FROM rbac_role WHERE slug = $slug LIMIT 1;',
			{ slug: seed.slug }
		);
		if (existing && existing.length > 0) {
			const currentPerms = Array.isArray(existing[0].permissions) ? existing[0].permissions : [];
			const backfillCandidates = ['mcp:use', 'notes:write', 'tasks:write'] as const;
			const missing = backfillCandidates.filter(
				(perm) => seed.permissions.includes(perm) && !currentPerms.includes(perm)
			);
			if (missing.length > 0) {
				await runQuery(
					db,
					'UPDATE $id SET permissions = $permissions, updated_at = $now;',
					{
						id: existing[0].id,
						permissions: [...currentPerms, ...missing],
						now
					}
				);
			}
			continue;
		}

		await runQuery(
			db,
			`CREATE rbac_role SET
				slug = $slug,
				name = $name,
				description = $description,
				permissions = $permissions,
				page_rules_json = $pageRulesJson,
				is_system = $isSystem,
				created_at = $now,
				updated_at = $now;`,
			{
				slug: seed.slug,
				name: seed.name,
				description: seed.description,
				permissions: seed.permissions,
				pageRulesJson: JSON.stringify(seed.pageRules),
				isSystem: seed.isSystem,
				now
			}
		);
	}
}

async function runBootstrap(): Promise<void> {
	const db = await getRawDb();
	await runQuery(db, WIKI_SCHEMA_SURQL);
	await ensureSystemRoles(db);
	await backfillLegacyWorkspaceIds(db);
	await ensureDefaultWorkspace(db);
	await seedInitialPagesIfEmpty(db);
	markDbBootstrapped(true);
}

export async function getDb(): Promise<Surreal> {
	if (!isDbBootstrapped()) {
		if (!bootstrapInFlight) {
			bootstrapInFlight = runBootstrap().finally(() => {
				bootstrapInFlight = null;
			});
		}
		await bootstrapInFlight;
	}
	return getRawDb();
}
