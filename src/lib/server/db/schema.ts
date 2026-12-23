import { sql } from 'drizzle-orm';
import {
	bigint,
	boolean,
	customType,
	date,
	index,
	integer,
	jsonb,
	numeric,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	vector,
	type AnyPgColumn
} from 'drizzle-orm/pg-core';

/**
 * PostgreSQL schema for Lolobase (Drizzle ORM).
 *
 * Conventions:
 * - Every generated surrogate key is UUID v4 (`uuid().primaryKey().defaultRandom()`).
 * - Tenant-scoped tables carry a non-null `workspace_id` FK with cascading delete
 *   unless a nullable relationship is explicitly needed (e.g. audit references).
 * - Timestamps are `timestamptz`; flexible document fields use `jsonb`.
 * - Required extensions: pgcrypto (gen_random_uuid), pg_trgm (trigram search),
 *   vector (pgvector embeddings). They are created in the initial migration and
 *   again by `bootstrapDb()` before migrations run.
 */

/** Embedding dimension for doc_chunks.embedding. Fixed at migration time. */
export const DOC_CHUNK_EMBEDDING_DIMENSIONS = 1536;

/** Key used in the workspace-scoped `settings` key/value table. */
export const WORKSPACE_SETTINGS_KEY = 'workspace';

export type PageStatus = 'published' | 'draft';
export type PageVisibility = 'public' | 'workspace' | 'private';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type DocsEventType = 'copy_markdown' | 'mcp_tool_call';
export type EventActorKind = 'human' | 'ai_agent' | 'bot' | 'system';
export type ReaderEscalationStatus = 'open' | 'triaged' | 'closed';
export type GitHubDeliveryStatus = 'processing' | 'completed' | 'failed';
export type WorkspaceSourceOfTruth = 'database' | 'git';
export type AssetStorageDriver = 'local' | 's3';
export type AssetLifecycleStatus = 'pending' | 'ready' | 'deleting' | 'failed';

export interface PageFrontmatter {
	[key: string]: unknown;
	icon?: string;
	aliases?: string[];
	/** Optional OpenAPI manifest source key/content for public docs rendering. */
	openapi?: string;
}

export interface PageRuleJson {
	match: 'exact' | 'prefix' | 'subtree';
	path: string;
	effect: 'allow' | 'deny';
	permissions: string[];
}

export interface KanbanChecklistItemJson {
	id: string;
	text: string;
	done: boolean;
}

/**
 * Drizzle has no built-in tsvector column, so declare it as a custom type.
 * `pages.search_vector` is a generated stored column (see below); the value
 * is maintained by PostgreSQL on every insert/update of title/description/content.
 */
const tsvector = customType<{ data: string; driverData: string }>({
	dataType() {
		return 'tsvector';
	}
});

const timestampWithTimezone = (name: string) =>
	timestamp(name, { withTimezone: true, mode: 'date' });

/** Better Auth organization (tenant root). */
export const organizations = pgTable(
	'organizations',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		name: text('name').notNull(),
		slug: text('slug').notNull(),
		logo: text('logo'),
		metadata: text('metadata'),
		/** Monotonic permission-revision counter (E18 cache invalidation). */
		permissionRevision: bigint('permission_revision', { mode: 'number' }).notNull().default(1),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [uniqueIndex('organizations_slug_unique').on(t.slug)]
);

export const workspaces = pgTable(
	'workspaces',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		organizationId: uuid('organization_id')
			.notNull()
			.references(() => organizations.id, { onDelete: 'cascade' }),
		slug: text('slug').notNull(),
		name: text('name').notNull(),
		description: text('description').notNull().default(''),
		icon: text('icon').notNull().default('📚'),
		homePath: text('home_path').notNull().default('home'),
		showDraftsInSidebar: boolean('show_drafts_in_sidebar').notNull().default(true),
		requireApprovalForEdits: boolean('require_approval_for_edits').notNull().default(false),
		isDefault: boolean('is_default').notNull().default(false),
		/** Monotonic content revision bumped in-transaction on public content mutations. */
		contentRevision: bigint('content_revision', { mode: 'number' }).notNull().default(1),
		/** Exclusive content source of truth (D-20261223-04). */
		sourceOfTruth: text('source_of_truth')
			.$type<WorkspaceSourceOfTruth>()
			.notNull()
			.default('database'),
		/** Validated public docs manifest (docs.json content) for this workspace. */
		docsManifest: jsonb('docs_manifest').$type<Record<string, unknown>>().notNull().default({}),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('workspaces_organization_slug_unique').on(t.organizationId, t.slug),
		index('workspaces_organization_idx').on(t.organizationId),
		index('workspaces_is_default_idx').on(t.isDefault)
	]
);

/** Global user identity. Workspace membership/role lives in `workspace_members`. */
export const users = pgTable(
	'users',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		email: text('email').notNull(),
		name: text('name').notNull(),
		/** Legacy single-role shorthand; workspace_members.role_id is authoritative per workspace. */
		role: text('role').notNull().default('editor'),
		passwordHash: text('password_hash').notNull().default(''),
		avatarColor: text('avatar_color').notNull().default('#6366f1'),
		/** Better Auth user fields. */
		emailVerified: boolean('email_verified').notNull().default(false),
		image: text('image'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('users_email_unique').on(t.email),
		index('users_role_idx').on(t.role)
	]
);

/** Better Auth credential / OAuth account rows. */
export const accounts = pgTable(
	'account',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		accountId: text('account_id').notNull(),
		providerId: text('provider_id').notNull(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		accessToken: text('access_token'),
		refreshToken: text('refresh_token'),
		idToken: text('id_token'),
		accessTokenExpiresAt: timestampWithTimezone('access_token_expires_at'),
		refreshTokenExpiresAt: timestampWithTimezone('refresh_token_expires_at'),
		scope: text('scope'),
		password: text('password'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('account_provider_account_unique').on(t.providerId, t.accountId),
		index('account_user_idx').on(t.userId)
	]
);

/** Better Auth browser sessions (separate from legacy native API token table `sessions`). */
export const authSessions = pgTable(
	'session',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		expiresAt: timestampWithTimezone('expires_at').notNull(),
		token: text('token').notNull(),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow(),
		ipAddress: text('ip_address'),
		userAgent: text('user_agent'),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		activeOrganizationId: uuid('active_organization_id')
	},
	(t) => [
		uniqueIndex('session_token_unique').on(t.token),
		index('session_user_idx').on(t.userId),
		index('session_expires_idx').on(t.expiresAt)
	]
);

export const verifications = pgTable(
	'verification',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		identifier: text('identifier').notNull(),
		value: text('value').notNull(),
		expiresAt: timestampWithTimezone('expires_at').notNull(),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [index('verification_identifier_idx').on(t.identifier)]
);

/** Better Auth organization plugin member rows (organization-level; workspace_members remains workspace RBAC). */
export const organizationMembers = pgTable(
	'member',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		organizationId: uuid('organization_id')
			.notNull()
			.references(() => organizations.id, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		role: text('role').notNull().default('member'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('member_organization_user_unique').on(t.organizationId, t.userId),
		index('member_organization_idx').on(t.organizationId),
		index('member_user_idx').on(t.userId)
	]
);

export const invitations = pgTable(
	'invitation',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		organizationId: uuid('organization_id')
			.notNull()
			.references(() => organizations.id, { onDelete: 'cascade' }),
		email: text('email').notNull(),
		role: text('role').notNull().default('member'),
		status: text('status').notNull().default('pending'),
		expiresAt: timestampWithTimezone('expires_at'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		inviterId: uuid('inviter_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' })
	},
	(t) => [
		index('invitation_organization_idx').on(t.organizationId),
		index('invitation_email_idx').on(t.email)
	]
);

/**
 * RBAC roles. `workspace_id` is NULL for global/system roles shared by every
 * workspace; custom workspace-scoped roles set it. Slugs remain globally unique
 * to match current routes such as /_rbac/<slug>.
 */
export const roles = pgTable(
	'roles',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
		slug: text('slug').notNull(),
		name: text('name').notNull(),
		description: text('description').notNull().default(''),
		permissions: jsonb('permissions').$type<string[]>().notNull().default([]),
		pageRules: jsonb('page_rules').$type<PageRuleJson[]>().notNull().default([]),
		isSystem: boolean('is_system').notNull().default(false),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('roles_workspace_slug_unique')
			.on(t.workspaceId, t.slug)
			.where(sql`workspace_id IS NOT NULL`),
		uniqueIndex('roles_global_slug_unique')
			.on(t.slug)
			.where(sql`workspace_id IS NULL`),
		index('roles_workspace_idx').on(t.workspaceId)
	]
);

export const workspaceMembers = pgTable(
	'workspace_members',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		roleId: uuid('role_id').references(() => roles.id, { onDelete: 'set null' }),
		joinedAt: timestampWithTimezone('joined_at').notNull().defaultNow(),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('workspace_members_workspace_user_unique').on(t.workspaceId, t.userId),
		index('workspace_members_workspace_idx').on(t.workspaceId),
		index('workspace_members_user_idx').on(t.userId),
		index('workspace_members_role_idx').on(t.roleId)
	]
);

export const sessions = pgTable(
	'sessions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull(),
		expiresAt: timestampWithTimezone('expires_at').notNull(),
		lastSeenAt: timestampWithTimezone('last_seen_at').notNull().defaultNow(),
		userAgent: text('user_agent').notNull().default(''),
		ipAddress: text('ip_address').notNull().default(''),
		legacySession: boolean('legacy_session').notNull().default(true),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('sessions_token_hash_unique').on(t.tokenHash),
		index('sessions_workspace_idx').on(t.workspaceId),
		index('sessions_user_idx').on(t.userId),
		index('sessions_expires_idx').on(t.expiresAt)
	]
);

/** Workspace-scoped key/value settings; JSONB `value` stores workspace config. */
export const settings = pgTable(
	'settings',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		value: jsonb('value').$type<Record<string, unknown>>().notNull().default({}),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('settings_workspace_key_unique').on(t.workspaceId, t.key),
		index('settings_workspace_idx').on(t.workspaceId)
	]
);

export const folders = pgTable(
	'folders',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		path: text('path').notNull(),
		label: text('label').notNull().default(''),
		icon: text('icon').notNull().default(''),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('folders_workspace_path_unique').on(t.workspaceId, t.path),
		index('folders_workspace_idx').on(t.workspaceId)
	]
);

export const pages = pgTable(
	'pages',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		organizationId: uuid('organization_id')
			.notNull()
			.default(sql`NULL::uuid`)
			.references(() => organizations.id, { onDelete: 'cascade' }),
		folderId: uuid('folder_id').references(() => folders.id, { onDelete: 'set null' }),
		slug: text('slug').notNull(),
		title: text('title').notNull(),
		description: text('description').notNull().default(''),
		icon: text('icon').notNull().default(''),
		content: text('content').notNull().default(''),
		status: text('status').$type<PageStatus>().notNull().default('published'),
		visibility: text('visibility')
			.$type<PageVisibility>()
			.notNull()
			.default('workspace'),
		frontmatter: jsonb('frontmatter').$type<PageFrontmatter>().notNull().default({}),
		isPinned: boolean('is_pinned').notNull().default(false),
		isLocked: boolean('is_locked').notNull().default(false),
		createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
		updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
		/** Generated stored tsvector over title (A), description (B), content (C), frontmatter (D). */
		searchVector: tsvector('search_vector').generatedAlwaysAs(
			sql`setweight(to_tsvector('simple', coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(description, '')), 'B') || setweight(to_tsvector('simple', coalesce(content, '')), 'C') || setweight(to_tsvector('simple', coalesce(frontmatter::text, '')), 'D')`
		),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('pages_workspace_slug_unique').on(t.workspaceId, t.slug),
		index('pages_workspace_idx').on(t.workspaceId),
		index('pages_workspace_status_idx').on(t.workspaceId, t.status),
		index('pages_folder_idx').on(t.folderId),
		index('pages_search_vector_gin_idx').using('gin', t.searchVector),
		index('pages_title_trgm_gin_idx').using('gin', t.title.op('gin_trgm_ops')),
		index('pages_slug_trgm_gin_idx').using('gin', t.slug.op('gin_trgm_ops'))
	]
);

export const pageVersions = pgTable(
	'page_versions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		pageId: uuid('page_id')
			.notNull()
			.references(() => pages.id, { onDelete: 'cascade' }),
		versionNumber: integer('version_number').notNull(),
		action: text('action').notNull(),
		slug: text('slug').notNull(),
		title: text('title').notNull(),
		description: text('description').notNull().default(''),
		content: text('content').notNull().default(''),
		tags: jsonb('tags').$type<string[]>().notNull().default([]),
		frontmatter: jsonb('frontmatter').$type<PageFrontmatter>().notNull().default({}),
		reason: text('reason').notNull().default(''),
		createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('page_versions_page_version_unique').on(t.pageId, t.versionNumber),
		index('page_versions_workspace_idx').on(t.workspaceId),
		index('page_versions_page_idx').on(t.pageId),
		index('page_versions_created_at_idx').on(t.createdAt)
	]
);

/**
 * Directed links between pages.
 *
 * Resolved links carry both source/target UUID FKs and target_slug. Broken
 * links store target_page_id = NULL plus the normalized target_slug so
 * BrokenLinksTable can query them; when a target page is deleted the FK action
 * ON DELETE SET NULL turns inbound edges into broken links automatically.
 */
export const pageLinks = pgTable(
	'page_links',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		sourcePageId: uuid('source_page_id')
			.notNull()
			.references(() => pages.id, { onDelete: 'cascade' }),
		targetPageId: uuid('target_page_id').references(() => pages.id, {
			onDelete: 'set null'
		}),
		targetSlug: text('target_slug').notNull(),
		linkText: text('link_text').notNull().default(''),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('page_links_source_target_idx').on(t.sourcePageId, t.targetPageId),
		uniqueIndex('page_links_source_target_slug_idx').on(t.sourcePageId, t.targetSlug),
		index('page_links_target_idx').on(t.targetPageId),
		index('page_links_target_slug_idx').on(t.targetSlug),
		index('page_links_workspace_idx').on(t.workspaceId)
	]
);

export const tags = pgTable(
	'tags',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		slug: text('slug').notNull(),
		color: text('color'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('tags_workspace_slug_unique').on(t.workspaceId, t.slug),
		index('tags_workspace_idx').on(t.workspaceId),
		index('tags_name_idx').on(t.name)
	]
);

export const pageTags = pgTable(
	'page_tags',
	{
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		pageId: uuid('page_id')
			.notNull()
			.references(() => pages.id, { onDelete: 'cascade' }),
		tagId: uuid('tag_id')
			.notNull()
			.references(() => tags.id, { onDelete: 'cascade' }),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		primaryKey({ columns: [t.pageId, t.tagId] }),
		index('page_tags_workspace_idx').on(t.workspaceId),
		index('page_tags_tag_idx').on(t.tagId),
		index('page_tags_page_idx').on(t.pageId)
	]
);

export const comments = pgTable(
	'comments',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		pageId: uuid('page_id')
			.notNull()
			.references(() => pages.id, { onDelete: 'cascade' }),
		parentId: uuid('parent_id').references((): AnyPgColumn => comments.id, {
			onDelete: 'cascade'
		}),
		authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
		authorName: text('author_name').notNull().default('Local Author'),
		body: text('body').notNull(),
		quoteText: text('quote_text').notNull().default(''),
		sectionId: text('section_id').notNull().default(''),
		isResolved: boolean('is_resolved').notNull().default(false),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		index('comments_workspace_idx').on(t.workspaceId),
		index('comments_page_idx').on(t.pageId),
		index('comments_parent_idx').on(t.parentId),
		index('comments_author_idx').on(t.authorId)
	]
);

export const approvals = pgTable(
	'approvals',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		pageId: uuid('page_id').references(() => pages.id, { onDelete: 'set null' }),
		pageSlug: text('page_slug').notNull(),
		baseVersionNumber: integer('base_version_number').notNull().default(1),
		proposedTitle: text('proposed_title').notNull(),
		proposedDescription: text('proposed_description').notNull().default(''),
		proposedIcon: text('proposed_icon').notNull().default(''),
		proposedContent: text('proposed_content').notNull().default(''),
		proposedTags: jsonb('proposed_tags').$type<string[]>().notNull().default([]),
		proposedStatus: text('proposed_status')
			.$type<PageStatus>()
			.notNull()
			.default('published'),
		reason: text('reason').notNull().default(''),
		status: text('status').$type<ApprovalStatus>().notNull().default('pending'),
		authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
		authorName: text('author_name').notNull().default('Local Author'),
		reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'set null' }),
		reviewerName: text('reviewer_name').notNull().default(''),
		reviewNote: text('review_note').notNull().default(''),
		source: text('source').notNull().default(''),
		sourceKey: text('source_key'),
		sourceMetadata: jsonb('source_metadata').$type<Record<string, unknown>>().notNull().default({}),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		reviewedAt: timestampWithTimezone('reviewed_at')
	},
	(t) => [
		index('approvals_workspace_idx').on(t.workspaceId),
		index('approvals_workspace_status_idx').on(t.workspaceId, t.status),
		index('approvals_page_idx').on(t.pageId),
		index('approvals_author_idx').on(t.authorId),
		uniqueIndex('approvals_workspace_source_key_unique')
			.on(t.workspaceId, t.sourceKey)
			.where(sql`source_key IS NOT NULL`)
	]
);

export const assets = pgTable(
	'assets',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		organizationId: uuid('organization_id')
			.notNull()
			.default(sql`NULL::uuid`)
			.references(() => organizations.id, { onDelete: 'cascade' }),
		fileName: text('file_name').notNull(),
		storedName: text('stored_name').notNull(),
		mimeType: text('mime_type').notNull(),
		kind: text('kind').notNull(),
		sizeBytes: integer('size_bytes').notNull().default(0),
		/** ObjectStore driver and formal/temporary object key. */
		driver: text('driver').$type<AssetStorageDriver>().notNull().default('local'),
		objectKey: text('object_key').notNull().default(''),
		status: text('status').$type<AssetLifecycleStatus>().notNull().default('ready'),
		sha256: text('sha256'),
		etag: text('etag'),
		readyAt: timestampWithTimezone('ready_at'),
		uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('assets_stored_name_unique').on(t.storedName),
		index('assets_workspace_idx').on(t.workspaceId),
		index('assets_status_idx').on(t.status),
		index('assets_workspace_status_idx').on(t.workspaceId, t.status),
		index('assets_driver_object_key_idx').on(t.driver, t.objectKey)
	]
);

export const drawings = pgTable(
	'drawings',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		title: text('title').notNull(),
		description: text('description').notNull().default(''),
		/** Excalidraw scene JSON (elements + appState), stored natively as JSONB. */
		canvasData: jsonb('canvas_data').$type<Record<string, unknown>>().notNull().default({}),
		elementCount: integer('element_count').notNull().default(0),
		createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdByName: text('created_by_name').notNull().default('Local Author'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [index('drawings_workspace_idx').on(t.workspaceId)]
);

export const notes = pgTable(
	'notes',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		title: text('title').notNull().default(''),
		content: text('content').notNull().default(''),
		tags: jsonb('tags').$type<string[]>().notNull().default([]),
		color: text('color').notNull().default('default'),
		isPinned: boolean('is_pinned').notNull().default(false),
		isArchived: boolean('is_archived').notNull().default(false),
		isDaily: boolean('is_daily').notNull().default(false),
		dailyDate: date('daily_date', { mode: 'string' }),
		linkedPageId: uuid('linked_page_id').references(() => pages.id, { onDelete: 'set null' }),
		authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
		authorName: text('author_name').notNull().default('Local Author'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		index('notes_workspace_idx').on(t.workspaceId),
		uniqueIndex('notes_workspace_daily_date_unique').on(t.workspaceId, t.dailyDate),
		index('notes_workspace_daily_idx').on(t.workspaceId, t.dailyDate),
		index('notes_linked_page_idx').on(t.linkedPageId),
		index('notes_title_trgm_gin_idx').using('gin', t.title.op('gin_trgm_ops')),
		index('notes_content_trgm_gin_idx').using('gin', t.content.op('gin_trgm_ops'))
	]
);

export const kanbanBoards = pgTable(
	'kanban_boards',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		title: text('title').notNull(),
		description: text('description').notNull().default(''),
		icon: text('icon').notNull().default('📋'),
		isDefault: boolean('is_default').notNull().default(false),
		createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdByName: text('created_by_name').notNull().default('Local Author'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		index('kanban_boards_workspace_idx').on(t.workspaceId),
		index('kanban_boards_workspace_default_idx').on(t.workspaceId, t.isDefault)
	]
);

export const kanbanColumns = pgTable(
	'kanban_columns',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		boardId: uuid('board_id')
			.notNull()
			.references(() => kanbanBoards.id, { onDelete: 'cascade' }),
		/** Stable external column key used by the UI, e.g. 'todo', 'doing', 'done'. */
		key: text('key').notNull(),
		title: text('title').notNull(),
		color: text('color').notNull().default('sky'),
		wipLimit: integer('wip_limit').notNull().default(0),
		position: integer('position').notNull().default(0),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('kanban_columns_board_key_unique').on(t.boardId, t.key),
		index('kanban_columns_workspace_idx').on(t.workspaceId),
		index('kanban_columns_board_position_idx').on(t.boardId, t.position)
	]
);

export const kanbanTasks = pgTable(
	'kanban_tasks',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		boardId: uuid('board_id')
			.notNull()
			.references(() => kanbanBoards.id, { onDelete: 'cascade' }),
		columnId: uuid('column_id')
			.notNull()
			.references(() => kanbanColumns.id, { onDelete: 'cascade' }),
		/** Fractional rank (numeric) so a single task move updates one row; rebalanced before precision exhaustion. */
		position: numeric('position', { precision: 24, scale: 12, mode: 'number' })
			.notNull()
			.default(0),
		title: text('title').notNull(),
		description: text('description').notNull().default(''),
		priority: text('priority').notNull().default('medium'),
		dueDate: date('due_date', { mode: 'string' }),
		tags: jsonb('tags').$type<string[]>().notNull().default([]),
		assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
		assigneeName: text('assignee_name').notNull().default(''),
		checklist: jsonb('checklist')
			.$type<KanbanChecklistItemJson[]>()
			.notNull()
			.default([]),
		linkedPageId: uuid('linked_page_id').references(() => pages.id, { onDelete: 'set null' }),
		linkedNoteId: uuid('linked_note_id').references(() => notes.id, { onDelete: 'set null' }),
		createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdByName: text('created_by_name').notNull().default('Local Author'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		index('kanban_tasks_workspace_idx').on(t.workspaceId),
		index('kanban_tasks_board_idx').on(t.boardId),
		uniqueIndex('kanban_tasks_column_position_unique').on(t.columnId, t.position),
		index('kanban_tasks_linked_page_idx').on(t.linkedPageId),
		index('kanban_tasks_linked_note_idx').on(t.linkedNoteId),
		index('kanban_tasks_title_trgm_gin_idx').using('gin', t.title.op('gin_trgm_ops')),
		index('kanban_tasks_description_trgm_gin_idx').using(
			'gin',
			t.description.op('gin_trgm_ops')
		)
	]
);

export const mcpTokens = pgTable(
	'mcp_tokens',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		ownerName: text('owner_name').notNull().default('User'),
		name: text('name').notNull(),
		tokenHash: text('token_hash').notNull(),
		keyPrefix: text('key_prefix').notNull(),
		keyTail: text('key_tail').notNull(),
		scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
		expiresAt: timestampWithTimezone('expires_at').notNull(),
		lastUsedAt: timestampWithTimezone('last_used_at'),
		isRevoked: boolean('is_revoked').notNull().default(false),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('mcp_tokens_token_hash_unique').on(t.tokenHash),
		index('mcp_tokens_workspace_idx').on(t.workspaceId),
		index('mcp_tokens_user_idx').on(t.userId),
		index('mcp_tokens_expires_idx').on(t.expiresAt)
	]
);

/**
 * Retrieval-augmented chunks for pages.
 *
 * Embedding model dimension is fixed per column: currently 1536 (OpenAI
 * text-embedding-3-small / ada-002 compatible). If the embedding model changes
 * before production data exists, update DOC_CHUNK_EMBEDDING_DIMENSIONS and
 * regenerate the initial migration.
 *
 * The HNSW vector index requires pgvector >= 0.5.0. On older pgvector builds,
 * replace `USING hnsw` with an ivfflat index or omit it in the migration.
 */
export const docChunks = pgTable(
	'doc_chunks',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		pageId: uuid('page_id')
			.notNull()
			.references(() => pages.id, { onDelete: 'cascade' }),
		pagePath: text('page_path').notNull().default(''),
		chunkIndex: integer('chunk_index').notNull().default(0),
		heading: text('heading').notNull().default(''),
		anchor: text('anchor').notNull().default(''),
		content: text('content').notNull(),
		contentHash: text('content_hash').notNull().default(''),
		tokenCount: integer('token_count').notNull().default(0),
		embedding: vector('embedding', { dimensions: DOC_CHUNK_EMBEDDING_DIMENSIONS }),
		visibility: text('visibility')
			.$type<PageVisibility>()
			.notNull()
			.default('workspace'),
		metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
		/** Lexical FTS vector over heading (A) + content (B), maintained by trigger. */
		searchVector: tsvector('search_vector'),
		/** CJK bigrams from heading/content (tokenizeSearchQuery-compatible), maintained by trigger. */
		contentBigrams: text('content_bigrams')
			.array()
			.notNull()
			.default(sql`'{}'::text[]`),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('doc_chunks_page_chunk_unique').on(t.pageId, t.chunkIndex),
		index('doc_chunks_workspace_visibility_idx').on(t.workspaceId, t.visibility),
		index('doc_chunks_workspace_page_path_idx').on(t.workspaceId, t.pagePath),
		index('doc_chunks_page_idx').on(t.pageId),
		index('doc_chunks_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
		index('doc_chunks_search_vector_gin_idx').using('gin', t.searchVector),
		index('doc_chunks_content_bigrams_gin_idx').using('gin', t.contentBigrams),
		index('doc_chunks_content_trgm_idx').using(
			'gin',
			sql`(coalesce(${t.heading}, '') || ' ' || ${t.content}) gin_trgm_ops`
		)
	]
);

export const readerEscalations = pgTable(
	'reader_escalations',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		question: text('question').notNull(),
		pagePath: text('page_path').notNull().default(''),
		pageUrl: text('page_url').notNull().default(''),
		contact: text('contact').notNull().default(''),
		status: text('status')
			.$type<ReaderEscalationStatus>()
			.notNull()
			.default('open'),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [index('reader_escalations_workspace_created_idx').on(t.workspaceId, t.createdAt)]
);

export const docsEvents = pgTable(
	'docs_events',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		eventType: text('event_type').$type<DocsEventType>().notNull(),
		pageId: uuid('page_id').references(() => pages.id, { onDelete: 'set null' }),
		pagePath: text('page_path').notNull().default(''),
		metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		index('docs_events_workspace_type_created_idx').on(t.workspaceId, t.eventType, t.createdAt),
		index('docs_events_workspace_page_idx').on(t.workspaceId, t.pageId)
	]
);

/**
 * Unified append-only analytics/audit events (F4). Never stores raw client IP
 * addresses; tenant isolation is enforced via organization_id + RLS.
 */
export const events = pgTable(
	'events',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		organizationId: uuid('organization_id')
			.notNull()
			.references(() => organizations.id, { onDelete: 'cascade' }),
		workspaceId: uuid('workspace_id').references(() => workspaces.id, {
			onDelete: 'cascade'
		}),
		type: text('type').notNull(),
		actorKind: text('actor_kind').$type<EventActorKind>().notNull().default('system'),
		actorId: text('actor_id'),
		path: text('path').notNull().default(''),
		meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		index('events_org_workspace_type_created_idx').on(
			t.organizationId,
			t.workspaceId,
			t.type,
			t.createdAt
		),
		index('events_org_workspace_created_idx').on(
			t.organizationId,
			t.workspaceId,
			t.createdAt
		),
		index('events_org_created_idx').on(t.organizationId, t.createdAt)
	]
);

export const githubSyncState = pgTable(
	'github_sync_state',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		repo: text('repo').notNull(),
		branch: text('branch').notNull(),
		lastSha: text('last_sha').notNull().default(''),
		lastBeforeSha: text('last_before_sha').notNull().default(''),
		lastCommitAt: timestampWithTimezone('last_commit_at'),
		lastSyncedAt: timestampWithTimezone('last_synced_at').notNull().defaultNow(),
		resyncRequired: boolean('resync_required').notNull().default(false),
		resyncReason: text('resync_reason').notNull().default(''),
		resyncSha: text('resync_sha').notNull().default(''),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow(),
		updatedAt: timestampWithTimezone('updated_at').notNull().defaultNow()
	},
	(t) => [uniqueIndex('github_sync_state_repo_branch_unique').on(t.repo, t.branch)]
);

export const githubSyncCommits = pgTable(
	'github_sync_commits',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		repo: text('repo').notNull(),
		branch: text('branch').notNull(),
		sha: text('sha').notNull(),
		commitAt: timestampWithTimezone('commit_at'),
		syncedAt: timestampWithTimezone('synced_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('github_sync_commits_repo_branch_sha_unique').on(t.repo, t.branch, t.sha),
		index('github_sync_commits_repo_branch_idx').on(t.repo, t.branch)
	]
);

export const githubWebhookDeliveries = pgTable(
	'github_webhook_deliveries',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		deliveryId: text('delivery_id').notNull(),
		event: text('event').notNull().default(''),
		repo: text('repo').notNull().default(''),
		branch: text('branch').notNull().default(''),
		status: text('status')
			.$type<GitHubDeliveryStatus>()
			.notNull()
			.default('processing'),
		claimToken: text('claim_token').notNull().default(''),
		claimedAt: timestampWithTimezone('claimed_at').notNull().defaultNow(),
		completedAt: timestampWithTimezone('completed_at'),
		receivedAt: timestampWithTimezone('received_at').notNull().defaultNow(),
		expiresAt: timestampWithTimezone('expires_at').notNull()
	},
	(t) => [
		uniqueIndex('github_webhook_deliveries_delivery_id_unique').on(t.deliveryId),
		index('github_webhook_deliveries_expires_idx').on(t.expiresAt)
	]
);

export const searchAnalytics = pgTable(
	'search_analytics',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		workspaceId: uuid('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
		query: text('query').notNull(),
		scope: text('scope').notNull().default('all'),
		resultCount: integer('result_count').notNull().default(0),
		zeroResult: boolean('zero_result').notNull().default(false),
		durationMs: integer('duration_ms'),
		clickedPageId: uuid('clicked_page_id').references(() => pages.id, {
			onDelete: 'set null'
		}),
		createdAt: timestampWithTimezone('created_at').notNull().defaultNow()
	},
	(t) => [
		index('search_analytics_workspace_created_idx').on(t.workspaceId, t.createdAt),
		index('search_analytics_zero_result_idx').on(t.workspaceId, t.zeroResult),
		index('search_analytics_query_trgm_gin_idx').using('gin', t.query.op('gin_trgm_ops'))
	]
);

export type OrganizationRow = typeof organizations.$inferSelect;
export type WorkspaceRow = typeof workspaces.$inferSelect;
export type NewWorkspaceRow = typeof workspaces.$inferInsert;
export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
export type RoleRow = typeof roles.$inferSelect;
export type NewRoleRow = typeof roles.$inferInsert;
export type WorkspaceMemberRow = typeof workspaceMembers.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type SettingRow = typeof settings.$inferSelect;
export type FolderRow = typeof folders.$inferSelect;
export type PageRow = typeof pages.$inferSelect;
export type NewPageRow = typeof pages.$inferInsert;
export type PageVersionRow = typeof pageVersions.$inferSelect;
export type PageLinkRow = typeof pageLinks.$inferSelect;
export type TagRow = typeof tags.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type ApprovalRow = typeof approvals.$inferSelect;
export type AssetRow = typeof assets.$inferSelect;
export type DrawingRow = typeof drawings.$inferSelect;
export type NoteRow = typeof notes.$inferSelect;
export type KanbanBoardRow = typeof kanbanBoards.$inferSelect;
export type KanbanColumnRow = typeof kanbanColumns.$inferSelect;
export type KanbanTaskRow = typeof kanbanTasks.$inferSelect;
export type McpTokenRow = typeof mcpTokens.$inferSelect;
export type DocChunkRow = typeof docChunks.$inferSelect;
export type SearchAnalyticsRow = typeof searchAnalytics.$inferSelect;
export type ReaderEscalationRow = typeof readerEscalations.$inferSelect;
export type DocsEventRow = typeof docsEvents.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type GitHubSyncStateRow = typeof githubSyncState.$inferSelect;
export type GitHubSyncCommitRow = typeof githubSyncCommits.$inferSelect;
export type GitHubWebhookDeliveryRow = typeof githubWebhookDeliveries.$inferSelect;
