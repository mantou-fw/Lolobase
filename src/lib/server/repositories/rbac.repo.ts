import { pageAccessRuleSchema } from '../../domain/rbac/rbac.schema.js';
import {
	ALL_PERMISSIONS,
	type PageAccessRule,
	type Permission,
	type RbacRole
} from '../../domain/rbac/rbac.types.js';
import { getDb } from '../db/surreal/bootstrap.js';
import { runQuery } from '../db/surreal/client.js';
import { toIdString, toIsoString, toRecordId } from '../db/surreal/record-id.js';

interface RawRoleRecord {
	id: unknown;
	slug: string;
	name: string;
	description?: string;
	permissions?: string[];
	page_rules_json?: string;
	is_system?: boolean;
	created_at?: unknown;
	updated_at?: unknown;
}

const VALID_PERMISSIONS = new Set<string>(ALL_PERMISSIONS);

function parsePermissions(raw: unknown): Permission[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((item): item is Permission => typeof item === 'string' && VALID_PERMISSIONS.has(item));
}

function parsePageRules(rawJson: string | undefined): PageAccessRule[] {
	if (!rawJson) return [];
	try {
		const parsed = JSON.parse(rawJson);
		if (!Array.isArray(parsed)) return [];
		const rules: PageAccessRule[] = [];
		for (const candidate of parsed) {
			const result = pageAccessRuleSchema.safeParse(candidate);
			if (result.success) rules.push(result.data);
		}
		return rules;
	} catch {
		return [];
	}
}

function mapRawToRole(raw: RawRoleRecord): RbacRole {
	return {
		id: toIdString(raw.id),
		slug: raw.slug,
		name: raw.name,
		description: raw.description ?? '',
		permissions: parsePermissions(raw.permissions),
		pageRules: parsePageRules(raw.page_rules_json),
		isSystem: Boolean(raw.is_system),
		createdAt: toIsoString(raw.created_at),
		updatedAt: toIsoString(raw.updated_at)
	};
}

export async function listAllRoles(): Promise<RbacRole[]> {
	const db = await getDb();
	const [rows] = await runQuery<[RawRoleRecord[]]>(
		db,
		'SELECT * FROM rbac_role ORDER BY is_system DESC, created_at ASC;'
	);
	return (rows ?? []).map(mapRawToRole);
}

export async function findRoleBySlug(slug: string): Promise<RbacRole | null> {
	const db = await getDb();
	const [rows] = await runQuery<[RawRoleRecord[]]>(
		db,
		'SELECT * FROM rbac_role WHERE slug = $slug LIMIT 1;',
		{ slug }
	);
	const first = rows?.[0];
	return first ? mapRawToRole(first) : null;
}

export async function insertRole(input: {
	slug: string;
	name: string;
	description: string;
	permissions: Permission[];
	pageRules: PageAccessRule[];
	isSystem: boolean;
	now: string;
}): Promise<RbacRole> {
	const db = await getDb();
	const [rows] = await runQuery<[RawRoleRecord[]]>(
		db,
		`CREATE rbac_role SET
			slug = $slug,
			name = $name,
			description = $description,
			permissions = $permissions,
			page_rules_json = $pageRulesJson,
			is_system = $isSystem,
			created_at = $now,
			updated_at = $now
		RETURN AFTER;`,
		{
			slug: input.slug,
			name: input.name,
			description: input.description,
			permissions: input.permissions,
			pageRulesJson: JSON.stringify(input.pageRules),
			isSystem: input.isSystem,
			now: input.now
		}
	);
	const created = rows?.[0];
	if (!created) throw new Error('Failed to create role');
	return mapRawToRole(created);
}

export async function updateRoleRecord(input: {
	id: string;
	name: string;
	description: string;
	permissions: Permission[];
	pageRules: PageAccessRule[];
	now: string;
}): Promise<RbacRole> {
	const db = await getDb();
	const [rows] = await runQuery<[RawRoleRecord[]]>(
		db,
		`UPDATE $id SET
			name = $name,
			description = $description,
			permissions = $permissions,
			page_rules_json = $pageRulesJson,
			updated_at = $now
		RETURN AFTER;`,
		{
			id: toRecordId(input.id),
			name: input.name,
			description: input.description,
			permissions: input.permissions,
			pageRulesJson: JSON.stringify(input.pageRules),
			now: input.now
		}
	);
	const updated = rows?.[0];
	if (!updated) throw new Error('Role not found');
	return mapRawToRole(updated);
}

export async function deleteRoleById(roleRecordId: string): Promise<void> {
	const db = await getDb();
	await runQuery(db, 'DELETE $id;', { id: toRecordId(roleRecordId) });
}
