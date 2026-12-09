export const ALL_PERMISSIONS = [
	'pages:read',
	'pages:write',
	'pages:delete',
	'pages:manage',
	'folders:manage',
	'comments:read',
	'comments:write',
	'comments:moderate',
	'approvals:submit',
	'approvals:review',
	'drawings:write',
	'notes:write',
	'tasks:write',
	'assets:write',
	'mcp:use',
	'workspaces:manage',
	'rbac:manage'
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

export const PAGE_RULE_PERMISSIONS = [
	'pages:read',
	'pages:write',
	'pages:delete',
	'pages:manage'
] as const;

export type PageRulePermission = (typeof PAGE_RULE_PERMISSIONS)[number];
export type PageRuleMatch = 'exact' | 'prefix' | 'subtree';
export type PageRuleEffect = 'allow' | 'deny';

export interface PageAccessRule {
	match: PageRuleMatch;
	path: string;
	effect: PageRuleEffect;
	permissions: PageRulePermission[];
}

export interface RbacRole {
	id: string;
	slug: string;
	name: string;
	description: string;
	permissions: Permission[];
	pageRules: PageAccessRule[];
	isSystem: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface RbacRoleWithUsage extends RbacRole {
	userCount: number;
}

export interface PermissionGroupMeta {
	group: string;
	items: Array<{
		permission: Permission;
		label: string;
		description: string;
	}>;
}

export const PERMISSION_GROUPS: PermissionGroupMeta[] = [
	{
		group: 'Pages & Folders',
		items: [
			{ permission: 'pages:read', label: 'Read Pages', description: 'View wiki pages, search, tags, and graph' },
			{ permission: 'pages:write', label: 'Create & Edit Pages', description: 'Author new pages and publish direct edits' },
			{ permission: 'pages:manage', label: 'Manage Pages', description: 'Pin, lock/unlock, move paths, and restore history' },
			{ permission: 'pages:delete', label: 'Delete Pages', description: 'Permanently delete wiki pages' },
			{ permission: 'folders:manage', label: 'Manage Folders', description: 'Create, rename, and delete sidebar folders' }
		]
	},
	{
		group: 'Collaboration & Approvals',
		items: [
			{ permission: 'comments:read', label: 'Read Comments', description: 'View page comments and inline annotations' },
			{ permission: 'comments:write', label: 'Post Comments', description: 'Add comments, annotations, and replies' },
			{ permission: 'comments:moderate', label: 'Moderate Comments', description: 'Resolve or delete any user comment' },
			{ permission: 'approvals:submit', label: 'Submit Edit Proposals', description: 'Propose page edits for admin/reviewer approval' },
			{ permission: 'approvals:review', label: 'Review Approvals', description: 'Approve or reject pending edit proposals' }
		]
	},
	{
		group: 'Notes & Kanban',
		items: [
			{ permission: 'notes:write', label: 'Manage Notes', description: 'Create, edit, pin, archive, and delete quick & daily notes' },
			{ permission: 'tasks:write', label: 'Manage Kanban & Tasks', description: 'Create boards, customize columns, and add, move, or edit task cards' }
		]
	},
	{
		group: 'Media & Administration',
		items: [
			{ permission: 'drawings:write', label: 'Canvas & Excalidraw', description: 'Create, edit, and delete vector canvases' },
			{ permission: 'assets:write', label: 'Manage Assets', description: 'Upload and remove local files and images' },
			{ permission: 'mcp:use', label: 'Use MCP & Tokens', description: 'Issue expiring personal MCP tokens and call /_mcp tools' },
			{ permission: 'workspaces:manage', label: 'Manage Workspaces', description: 'Create, edit, delete workspaces and settings' },
			{ permission: 'rbac:manage', label: 'Manage RBAC & Users', description: 'Configure roles, path rules, and assign user roles' }
		]
	}
];
