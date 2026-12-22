import { ChartColumn, Image, KeyRound, Layers, Settings, Shield } from '@lucide/svelte';
import type { Component } from 'svelte';
import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
import type { Permission, RbacRole } from '#lib/domain/rbac/rbac.types.js';

export interface AdminNavItem {
	href: string;
	label: string;
	description: string;
	icon: Component<{ class?: string }>;
	requiredPermission: Permission | null;
}

export const ADMIN_NAV_ITEMS: AdminNavItem[] = [
	{
		href: '/_settings',
		label: 'General & Backups',
		description: 'Workspace configuration, passphrase lock, and backups',
		icon: Settings,
		requiredPermission: null
	},
	{
		href: '/_workspaces',
		label: 'Workspaces',
		description: 'Create, switch, and manage isolated knowledge bases',
		icon: Layers,
		requiredPermission: null
	},
	{
		href: '/_assets',
		label: 'Assets',
		description: 'Manage uploaded local images and documents',
		icon: Image,
		requiredPermission: null
	},
	{
		href: '/_tokens',
		label: 'MCP & Tokens',
		description: 'Issue expiring MCP access tokens and client configs',
		icon: KeyRound,
		requiredPermission: 'mcp:use'
	},
	{
		href: '/_analytics',
		label: 'Docs Analytics',
		description: 'Search gaps, Markdown copies, MCP tool usage, and Reader handoffs',
		icon: ChartColumn,
		requiredPermission: 'workspaces:manage'
	},
	{
		href: '/_rbac',
		label: 'RBAC & Roles',
		description: 'Manage roles, permissions, path rules, and user access',
		icon: Shield,
		requiredPermission: 'rbac:manage'
	}
];

export function getVisibleAdminNavItems(role: RbacRole | null | undefined): AdminNavItem[] {
	return ADMIN_NAV_ITEMS.filter(
		(item) => item.requiredPermission === null || hasPermission(role, item.requiredPermission)
	);
}
