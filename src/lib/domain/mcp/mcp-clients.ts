export const MCP_TOKEN_PLACEHOLDER = 'wkb_YOUR_TOKEN_HERE';

export interface McpClientSnippet {
	key: string;
	label: string;
	hint: string;
	buildSnippet: (endpointUrl: string, token: string) => string;
}

const SERVER_NAME = 'wiki-kb';

export const MCP_CLIENT_SNIPPETS: McpClientSnippet[] = [
	{
		key: 'claude-code',
		label: 'Claude Code',
		hint: 'Run in your terminal to register this local wiki MCP server',
		buildSnippet: (url, token) =>
			`claude mcp add --transport http ${SERVER_NAME} ${url} --header "Authorization: Bearer ${token}"`
	},
	{
		key: 'cursor',
		label: 'Cursor',
		hint: 'Add to ~/.cursor/mcp.json or .cursor/mcp.json',
		buildSnippet: (url, token) =>
			JSON.stringify(
				{
					mcpServers: {
						[SERVER_NAME]: {
							url,
							headers: {
								Authorization: `Bearer ${token}`
							}
						}
					}
				},
				null,
				2
			)
	},
	{
		key: 'vscode',
		label: 'VS Code',
		hint: 'Add to .vscode/mcp.json',
		buildSnippet: (url, token) =>
			JSON.stringify(
				{
					servers: {
						[SERVER_NAME]: {
							type: 'http',
							url,
							headers: {
								Authorization: `Bearer ${token}`
							}
						}
					}
				},
				null,
				2
			)
	},
	{
		key: 'curl',
		label: 'cURL Test',
		hint: 'Verify JSON-RPC tools/list directly from the terminal',
		buildSnippet: (url, token) =>
			`curl -s -X POST "${url}" \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer ${token}" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`
	}
];
