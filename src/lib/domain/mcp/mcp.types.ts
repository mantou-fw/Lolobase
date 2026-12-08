export const MCP_SCOPES = [
	'mcp:read',
	'mcp:write',
	'pages:read',
	'pages:write',
	'comments:read',
	'comments:write',
	'approvals:submit'
] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

export const TOKEN_EXPIRATION_PRESETS = ['1h', '24h', '7d', '30d', '90d', '1y', 'custom'] as const;

export type TokenExpirationPreset = (typeof TOKEN_EXPIRATION_PRESETS)[number];

export interface TokenExpirationOption {
	value: TokenExpirationPreset;
	label: string;
	durationMs: number | null;
}

export const TOKEN_EXPIRATION_OPTIONS: TokenExpirationOption[] = [
	{ value: '1h', label: '1 Hour', durationMs: 60 * 60 * 1000 },
	{ value: '24h', label: '24 Hours', durationMs: 24 * 60 * 60 * 1000 },
	{ value: '7d', label: '7 Days', durationMs: 7 * 24 * 60 * 60 * 1000 },
	{ value: '30d', label: '30 Days', durationMs: 30 * 24 * 60 * 60 * 1000 },
	{ value: '90d', label: '90 Days', durationMs: 90 * 24 * 60 * 60 * 1000 },
	{ value: '1y', label: '1 Year', durationMs: 365 * 24 * 60 * 60 * 1000 },
	{ value: 'custom', label: 'Custom date & time', durationMs: null }
];

export interface McpScopeMeta {
	scope: McpScope;
	label: string;
	description: string;
}

export const MCP_SCOPE_DESCRIPTIONS: McpScopeMeta[] = [
	{
		scope: 'mcp:read',
		label: 'MCP Read Access',
		description: 'Required to connect and call read-only MCP tools & resources'
	},
	{
		scope: 'mcp:write',
		label: 'MCP Write Access',
		description: 'Required to invoke mutating MCP tools (create/update/comment/propose)'
	},
	{
		scope: 'pages:read',
		label: 'Read Pages & Graph',
		description: 'List, search, and read wiki pages, tags, and knowledge graph'
	},
	{
		scope: 'pages:write',
		label: 'Create & Edit Pages',
		description: 'Create new wiki pages and update existing pages (within your RBAC rules)'
	},
	{
		scope: 'comments:read',
		label: 'Read Comments',
		description: 'Read page comments and inline text annotations'
	},
	{
		scope: 'comments:write',
		label: 'Post Comments',
		description: 'Add comments and annotations to wiki pages'
	},
	{
		scope: 'approvals:submit',
		label: 'Submit Edit Proposals',
		description: 'Submit proposed page edits into the pending approval queue'
	}
];

export type McpTokenStatus = 'active' | 'expired' | 'revoked';

export interface McpTokenSummary {
	id: string;
	name: string;
	keyPrefix: string;
	keyTail: string;
	workspaceId: string;
	ownerId: string;
	ownerName: string;
	scopes: McpScope[];
	expiresAt: string;
	lastUsedAt: string | null;
	isRevoked: boolean;
	status: McpTokenStatus;
	createdAt: string;
}

export interface McpCreatedTokenResult {
	token: McpTokenSummary;
	plaintextToken: string;
}

export interface McpToolDescriptor {
	name: string;
	description: string;
	readOnly: boolean;
	requiredScopes: McpScope[];
	inputSchema: Record<string, unknown>;
}
