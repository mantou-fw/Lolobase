import { and, eq, isNull } from 'drizzle-orm';
import { extractInternalLinks } from '../../domain/page/page-links.js';
import { normalizeSegment } from '../../domain/page/page-path.js';
import { SYSTEM_ROLE_SEEDS } from '../../domain/rbac/rbac.policy.js';
import { DEFAULT_WORKSPACE_SLUG } from '../../domain/workspace/workspace.types.js';
import { db as defaultDb, type Database, type DbTransaction } from './client.js';
import { ensureDefaultOrganization } from '../repositories/organization.repo.js';
import { INITIAL_SEED_PAGES } from './seed-pages.js';
import {
	pageLinks,
	pageTags,
	pageVersions,
	pages,
	roles,
	settings,
	tags,
	workspaces,
	WORKSPACE_SETTINGS_KEY
} from './schema.js';

export interface SeedSummary {
	workspaceId: string;
	workspaceSlug: string;
	workspaceCreated: boolean;
	rolesUpserted: number;
	pagesInserted: number;
	pagesExisting: number;
	versionsInserted: number;
	tagsUpserted: number;
	pageTagsInserted: number;
	linksInserted: number;
}

async function seedInTransaction(
	tx: DbTransaction,
	now: Date
): Promise<SeedSummary> {
	// 1. Default organization + workspace (idempotent by unique slug).
	const organizationId = await ensureDefaultOrganization(tx, now);
	let [workspace] = await tx
		.select({ id: workspaces.id })
		.from(workspaces)
		.where(
			and(
				eq(workspaces.organizationId, organizationId),
				eq(workspaces.slug, DEFAULT_WORKSPACE_SLUG)
			)
		)
		.limit(1);

	let workspaceCreated = false;
	if (!workspace) {
		const inserted = await tx
			.insert(workspaces)
			.values({
				organizationId,
				slug: DEFAULT_WORKSPACE_SLUG,
				name: 'Wiki KB',
				description: 'Local-first SvelteKit + PostgreSQL Knowledge Base',
				icon: '📚',
				homePath: 'home',
				showDraftsInSidebar: true,
				requireApprovalForEdits: false,
				isDefault: true,
				createdAt: now,
				updatedAt: now
			})
			.onConflictDoNothing({ target: [workspaces.organizationId, workspaces.slug] })
			.returning({ id: workspaces.id });

		workspace = inserted[0];
		workspaceCreated = inserted.length > 0;
		if (!workspace) {
			// Another concurrent bootstrap won the insert race.
			[workspace] = await tx
				.select({ id: workspaces.id })
				.from(workspaces)
				.where(
					and(
						eq(workspaces.organizationId, organizationId),
						eq(workspaces.slug, DEFAULT_WORKSPACE_SLUG)
					)
				)
				.limit(1);
		}
	}

	if (!workspace) {
		throw new Error('Failed to create or resolve the default workspace');
	}
	const workspaceId = workspace.id;

	// 2. Workspace settings as a single JSONB value row.
	await tx
		.insert(settings)
		.values({
			workspaceId,
			key: WORKSPACE_SETTINGS_KEY,
			value: {
				siteTitle: 'Wiki KB',
				siteDescription: 'Local-first SvelteKit + PostgreSQL Knowledge Base',
				homePath: 'home',
				showDraftsInSidebar: true,
				requireApprovalForEdits: false
			},
			createdAt: now,
			updatedAt: now
		})
		.onConflictDoNothing({ target: [settings.workspaceId, settings.key] });

	// 3. System RBAC roles (upsert keeps metadata canonical and is rerun-safe).
	let rolesUpserted = 0;
	for (const roleSeed of SYSTEM_ROLE_SEEDS) {
		const [existingRole] = await tx
			.select({ id: roles.id })
			.from(roles)
			.where(and(eq(roles.slug, roleSeed.slug), isNull(roles.workspaceId)))
			.limit(1);
		if (existingRole) {
			await tx
				.update(roles)
				.set({
					name: roleSeed.name,
					description: roleSeed.description,
					permissions: [...roleSeed.permissions],
					pageRules: roleSeed.pageRules,
					isSystem: true,
					updatedAt: now
				})
				.where(eq(roles.id, existingRole.id));
		} else {
			await tx.insert(roles).values({
				workspaceId: null,
				slug: roleSeed.slug,
				name: roleSeed.name,
				description: roleSeed.description,
				permissions: [...roleSeed.permissions],
				pageRules: roleSeed.pageRules,
				isSystem: roleSeed.isSystem,
				createdAt: now,
				updatedAt: now
			});
		}
		rolesUpserted += 1;
	}

	// 4. Starter pages, versions, tags, and resolved internal links.
	// Only seed starter content when the workspace is created in this run; later
	// seed reruns must never resurrect deleted pages, tags, or links.
	let pagesInserted = 0;
	let pagesExisting = 0;
	let versionsInserted = 0;
	let tagsUpserted = 0;
	let pageTagsInserted = 0;
	let linksInserted = 0;

	if (workspaceCreated) {
		const existingPages = await tx
			.select({ id: pages.id, slug: pages.slug })
			.from(pages)
			.where(eq(pages.workspaceId, workspaceId));
		const pageIdByPath = new Map(existingPages.map((page) => [page.slug, page.id]));
		const newlyInsertedPageIds = new Set<string>();

		for (const seed of INITIAL_SEED_PAGES) {
			const existingPageId = pageIdByPath.get(seed.path);
			let pageId = existingPageId;

			if (existingPageId) {
				pagesExisting += 1;
			} else {
				const insertedPages = await tx
					.insert(pages)
					.values({
						workspaceId,
						slug: seed.path,
						title: seed.title,
						description: seed.description,
						icon: seed.icon,
						content: seed.content,
						status: 'published',
						visibility: 'workspace',
						frontmatter: {
							icon: seed.icon,
							tags: seed.tags
						},
						isPinned: seed.isPinned,
						isLocked: false,
						createdAt: now,
						updatedAt: now
					})
					.onConflictDoNothing({ target: [pages.workspaceId, pages.slug] })
					.returning({ id: pages.id });

				pageId = insertedPages[0]?.id;
				if (pageId) {
					pagesInserted += 1;
					newlyInsertedPageIds.add(pageId);
				} else {
					// Concurrent seed or pre-existing page with the same slug.
					const [resolved] = await tx
						.select({ id: pages.id })
						.from(pages)
						.where(and(eq(pages.workspaceId, workspaceId), eq(pages.slug, seed.path)))
						.limit(1);
					pageId = resolved?.id;
					pagesExisting += 1;
				}
				if (pageId) {
					pageIdByPath.set(seed.path, pageId);
				}
			}

			if (!pageId || !newlyInsertedPageIds.has(pageId)) continue;

			const [existingVersion] = await tx
				.select({ id: pageVersions.id })
				.from(pageVersions)
				.where(
					and(eq(pageVersions.pageId, pageId), eq(pageVersions.versionNumber, 1))
				)
				.limit(1);

			if (!existingVersion) {
				const insertedVersions = await tx
					.insert(pageVersions)
					.values({
						workspaceId,
						pageId,
						versionNumber: 1,
						action: 'created',
						slug: seed.path,
						title: seed.title,
						description: seed.description,
						content: seed.content,
						tags: seed.tags,
						frontmatter: {
							icon: seed.icon,
							tags: seed.tags
						},
						reason: 'Initial seed',
						createdAt: now
					})
					.onConflictDoNothing({
						target: [pageVersions.pageId, pageVersions.versionNumber]
					})
					.returning({ id: pageVersions.id });
				versionsInserted += insertedVersions.length;
			}

			for (const tagName of seed.tags) {
				const tagSlug = normalizeSegment(tagName);
				if (!tagSlug) continue;
				const [tagRow] = await tx
					.insert(tags)
					.values({
						workspaceId,
						name: tagName,
						slug: tagSlug,
						createdAt: now
					})
					.onConflictDoUpdate({
						target: [tags.workspaceId, tags.slug],
						set: { name: tagName }
					})
					.returning({ id: tags.id });

				if (!tagRow) continue;
				tagsUpserted += 1;
				const insertedPageTags = await tx
					.insert(pageTags)
					.values({
						workspaceId,
						pageId,
						tagId: tagRow.id,
						createdAt: now
					})
					.onConflictDoNothing({ target: [pageTags.pageId, pageTags.tagId] })
					.returning({ pageId: pageTags.pageId });

				pageTagsInserted += insertedPageTags.length;
			}
		}

		// 5. Resolved page links between newly seeded pages.
		for (const seed of INITIAL_SEED_PAGES) {
			const sourcePageId = pageIdByPath.get(seed.path);
			if (!sourcePageId || !newlyInsertedPageIds.has(sourcePageId)) continue;

			const targetPaths = new Set(extractInternalLinks(seed.content));
			for (const targetPath of targetPaths) {
				const targetPageId = pageIdByPath.get(targetPath);
				if (!targetPageId || targetPageId === sourcePageId) continue;

				const insertedLinks = await tx
					.insert(pageLinks)
					.values({
						workspaceId,
						sourcePageId,
						targetPageId,
						targetSlug: targetPath,
						linkText: targetPath,
						createdAt: now
					})
					.onConflictDoNothing({
						target: [pageLinks.sourcePageId, pageLinks.targetSlug]
					})
					.returning({ id: pageLinks.id });

				linksInserted += insertedLinks.length;
			}
		}
	} else {
		const existingPages = await tx
			.select({ id: pages.id })
			.from(pages)
			.where(eq(pages.workspaceId, workspaceId));
		pagesExisting = existingPages.length;
	}

	return {
		workspaceId,
		workspaceSlug: DEFAULT_WORKSPACE_SLUG,
		workspaceCreated,
		rolesUpserted,
		pagesInserted,
		pagesExisting,
		versionsInserted,
		tagsUpserted,
		pageTagsInserted,
		linksInserted
	};
}

/**
 * Idempotent PostgreSQL seed. All writes use ON CONFLICT DO NOTHING/DO UPDATE,
 * so running it repeatedly (or concurrently) never raises unique violations.
 */
export async function seedDatabase(database: Database = defaultDb): Promise<SeedSummary> {
	const now = new Date();
	return database.transaction(async (tx) => seedInTransaction(tx as DbTransaction, now));
}
