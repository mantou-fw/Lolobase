import { normalizePagePath } from '../page/page-path.js';
import {
	ALL_PERMISSIONS,
	type PageAccessRule,
	type PageRulePermission,
	type Permission,
	type RbacRole
} from './rbac.types.js';

export interface BuiltInRoleSeed {
	slug: string;
	name: string;
	description: string;
	permissions: Permission[];
	pageRules: PageAccessRule[];
	isSystem: boolean;
}

export const SYSTEM_ROLE_SEEDS: BuiltInRoleSeed[] = [
	{
		slug: 'admin',
		name: 'Administrator',
		description: 'Full unrestricted access across all workspaces, pages, approvals, and RBAC settings.',
		permissions: [...ALL_PERMISSIONS],
		pageRules: [],
		isSystem: true
	},
	{
		slug: 'editor',
		name: 'Editor',
		description: 'Can create, edit, move, and organize pages, folders, canvases, assets, and comments.',
		permissions: [
			'pages:read',
			'pages:write',
			'pages:manage',
			'folders:manage',
			'comments:read',
			'comments:write',
			'approvals:submit',
			'drawings:write',
			'notes:write',
			'tasks:write',
			'assets:write',
			'mcp:use'
		],
		pageRules: [],
		isSystem: true
	},
	{
		slug: 'reviewer',
		name: 'Reviewer',
		description: 'Can read and edit pages, moderate discussions, and approve or reject edit proposals.',
		permissions: [
			'pages:read',
			'pages:write',
			'comments:read',
			'comments:write',
			'comments:moderate',
			'approvals:submit',
			'approvals:review',
			'notes:write',
			'tasks:write',
			'mcp:use'
		],
		pageRules: [],
		isSystem: true
	},
	{
		slug: 'viewer',
		name: 'Viewer',
		description: 'Read-only access to pages with ability to post comments, annotations, and submit edit proposals.',
		permissions: ['pages:read', 'comments:read', 'comments:write', 'approvals:submit', 'mcp:use'],
		pageRules: [],
		isSystem: true
	}
];

function matchesPageRule(rule: PageAccessRule, normalizedPath: string): boolean {
	if (rule.path === '*') return true;
	const rulePath = normalizePagePath(rule.path);
	if (!rulePath) return false;

	if (rule.match === 'exact') {
		return normalizedPath === rulePath;
	}
	if (rule.match === 'subtree') {
		return normalizedPath === rulePath || normalizedPath.startsWith(`${rulePath}/`);
	}
	// prefix
	return normalizedPath.startsWith(rulePath);
}

function ruleSpecificityScore(rule: PageAccessRule): number {
	if (rule.path === '*') return 0;
	const depthWeight = normalizePagePath(rule.path).length * 10;
	const matchWeight = rule.match === 'exact' ? 3 : rule.match === 'subtree' ? 2 : 1;
	return depthWeight + matchWeight;
}

export function isSuperAdminRole(role: RbacRole | null | undefined): boolean {
	if (!role) return false;
	return role.slug === 'admin' || role.permissions.includes('rbac:manage');
}

export function hasPermission(
	role: RbacRole | null | undefined,
	permission: Permission
): boolean {
	if (!role) return false;
	if (isSuperAdminRole(role)) return true;
	return role.permissions.includes(permission);
}

export function canAccessPage(
	role: RbacRole | null | undefined,
	permission: PageRulePermission,
	rawPagePath: string
): boolean {
	if (!role) return false;
	if (isSuperAdminRole(role)) return true;

	const normalizedPath = normalizePagePath(rawPagePath);
	const matchingRules = role.pageRules.filter(
		(rule) => rule.permissions.includes(permission) && matchesPageRule(rule, normalizedPath)
	);

	if (matchingRules.length === 0) {
		return role.permissions.includes(permission);
	}

	matchingRules.sort((a, b) => {
		const diff = ruleSpecificityScore(b) - ruleSpecificityScore(a);
		if (diff !== 0) return diff;
		if (a.effect === b.effect) return 0;
		return a.effect === 'deny' ? -1 : 1;
	});

	return matchingRules[0].effect === 'allow';
}
