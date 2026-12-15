<script lang="ts">
	import { AlertTriangle, Check, Clock, Copy, KeyRound } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import {
		MCP_SCOPE_DESCRIPTIONS,
		TOKEN_EXPIRATION_OPTIONS,
		type McpCreatedTokenResult,
		type McpScope,
		type TokenExpirationPreset
	} from '#lib/domain/mcp/mcp.types.js';
	import { createMcpTokenCommand } from '#lib/remote/mcp.remote.js';
	import McpConnectSnippets from './McpConnectSnippets.svelte';

	interface WorkspaceOption {
		slug: string;
		name: string;
	}

	interface Props {
		open: boolean;
		workspaces: WorkspaceOption[];
		defaultWorkspaceSlug: string;
		onCreated?: (result: McpCreatedTokenResult) => void;
	}

	let {
		open = $bindable(false),
		workspaces,
		defaultWorkspaceSlug,
		onCreated
	}: Props = $props();

	const READ_ONLY_SCOPES: McpScope[] = [
		'mcp:read',
		'pages:read',
		'comments:read',
		'approvals:read',
		'notes:read',
		'tasks:read'
	];
	const FULL_ACCESS_SCOPES: McpScope[] = [
		'mcp:read',
		'mcp:write',
		'pages:read',
		'pages:write',
		'comments:read',
		'approvals:read',
		'comments:write',
		'approvals:submit',
		'notes:read',
		'notes:write',
		'tasks:read',
		'tasks:write'
	];

	function defaultCustomDatetimeLocal(): string {
		const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
	}

	let name = $state('');
	let workspaceId = $state('default');
	let selectedScopes = $state<McpScope[]>([...READ_ONLY_SCOPES]);
	let expirationPreset = $state<TokenExpirationPreset>('30d');
	let customExpiresLocal = $state(defaultCustomDatetimeLocal());
	let isSubmitting = $state(false);
	let createdResult = $state<McpCreatedTokenResult | null>(null);
	let copiedToken = $state(false);

	function resetForm() {
		name = '';
		workspaceId = defaultWorkspaceSlug || workspaces[0]?.slug || 'default';
		selectedScopes = [...READ_ONLY_SCOPES];
		expirationPreset = '30d';
		customExpiresLocal = defaultCustomDatetimeLocal();
		createdResult = null;
		copiedToken = false;
	}

	function toggleScope(scope: McpScope) {
		if (selectedScopes.includes(scope)) {
			selectedScopes = selectedScopes.filter((item) => item !== scope);
		} else {
			selectedScopes = [...selectedScopes, scope];
		}
	}

	async function copyPlaintextToken() {
		if (!createdResult) return;
		try {
			await navigator.clipboard.writeText(createdResult.plaintextToken);
			copiedToken = true;
			toast.success('Copied MCP token to clipboard');
			setTimeout(() => {
				copiedToken = false;
			}, 1800);
		} catch {
			toast.error('Unable to copy token');
		}
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();

		if (selectedScopes.length === 0) {
			toast.error('Select at least one scope');
			return;
		}

		let customExpiresAt: string | undefined;
		if (expirationPreset === 'custom') {
			const parsed = new Date(customExpiresLocal);
			if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
				toast.error('Custom expiration time must be in the future');
				return;
			}
			customExpiresAt = parsed.toISOString();
		}

		isSubmitting = true;
		try {
			const result = await createMcpTokenCommand({
				name: name.trim(),
				workspaceId,
				scopes: $state.snapshot(selectedScopes),
				expirationPreset,
				customExpiresAt
			});
			createdResult = result;
			toast.success(`Issued MCP token "${result.token.name}"`);
			onCreated?.(result);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to create MCP token');
		} finally {
			isSubmitting = false;
		}
	}

	function closeDialog() {
		open = false;
		createdResult = null;
	}

	function formatExpiry(iso: string): string {
		const date = new Date(iso);
		return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
	}
</script>

<Dialog.Root
	bind:open
	onOpenChange={(isOpen) => {
		if (isOpen) {
			resetForm();
		} else {
			createdResult = null;
		}
	}}
>
	<Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-xl">
		{#if createdResult}
			<Dialog.Header>
				<Dialog.Title class="flex items-center gap-2">
					<KeyRound class="size-5 text-emerald-600" />
					<span>Token Created: {createdResult.token.name}</span>
				</Dialog.Title>
				<Dialog.Description>
					Save this token now. Only its SHA-256 hash is stored in SurrealDB — it cannot be retrieved again.
				</Dialog.Description>
			</Dialog.Header>

			<div class="space-y-4">
				<div
					class="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200"
				>
					<AlertTriangle class="mt-0.5 size-4 shrink-0" />
					<div class="space-y-0.5">
						<p class="font-medium">This plaintext token is displayed once.</p>
						<p class="opacity-90">
							Expires on <strong>{formatExpiry(createdResult.token.expiresAt)}</strong> · Workspace
							<code class="font-mono">{createdResult.token.workspaceId}</code>
						</p>
					</div>
				</div>

				<div class="space-y-1.5">
					<Label for="created-mcp-token">Personal MCP Token</Label>
					<div class="flex items-center gap-2">
						<Input
							id="created-mcp-token"
							value={createdResult.plaintextToken}
							readonly
							class="font-mono text-xs"
						/>
						<Button type="button" variant="secondary" size="sm" class="shrink-0 gap-1.5" onclick={copyPlaintextToken}>
							{#if copiedToken}
								<Check class="size-4 text-emerald-600" />
								<span>Copied</span>
							{:else}
								<Copy class="size-4" />
								<span>Copy</span>
							{/if}
						</Button>
					</div>
				</div>

				<div class="space-y-2 border-t border-border pt-3">
					<p class="text-xs font-medium text-muted-foreground">
						Ready-to-Use Client Configuration (prefilled with your new token)
					</p>
					<McpConnectSnippets token={createdResult.plaintextToken} compact />
				</div>
			</div>

			<Dialog.Footer>
				<Button type="button" onclick={closeDialog}>Done</Button>
			</Dialog.Footer>
		{:else}
			<Dialog.Header>
				<Dialog.Title>Create MCP Access Token</Dialog.Title>
				<Dialog.Description>
					Issue a scoped, expiring bearer token for AI assistants and MCP clients to access your local Wiki KB.
				</Dialog.Description>
			</Dialog.Header>

			<form onsubmit={handleSubmit} class="space-y-4">
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<Label for="mcp-token-name">Token Name</Label>
						<Input
							id="mcp-token-name"
							bind:value={name}
							placeholder="Claude Desktop / Cursor"
							required
						/>
					</div>

					<div class="space-y-1.5">
						<Label for="mcp-token-workspace">Target Workspace</Label>
						<select
							id="mcp-token-workspace"
							bind:value={workspaceId}
							class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
						>
							{#each workspaces as ws (ws.slug)}
								<option value={ws.slug}>{ws.name} ({ws.slug})</option>
							{/each}
						</select>
					</div>
				</div>

				<div class="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
					<div class="flex items-center gap-1.5 text-xs font-medium text-foreground">
						<Clock class="size-3.5 text-muted-foreground" />
						<span>Expiration Time</span>
					</div>

					<div class="grid gap-2 sm:grid-cols-2">
						<div class="space-y-1">
							<Label for="mcp-token-expiry" class="text-xs text-muted-foreground">Preset Duration</Label>
							<select
								id="mcp-token-expiry"
								bind:value={expirationPreset}
								class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
							>
								{#each TOKEN_EXPIRATION_OPTIONS as opt (opt.value)}
									<option value={opt.value}>{opt.label}</option>
								{/each}
							</select>
						</div>

						{#if expirationPreset === 'custom'}
							<div class="space-y-1">
								<Label for="mcp-token-custom-expiry" class="text-xs text-muted-foreground">
									Custom Expiry Date &amp; Time
								</Label>
								<Input
									id="mcp-token-custom-expiry"
									type="datetime-local"
									bind:value={customExpiresLocal}
									required
								/>
							</div>
						{/if}
					</div>
				</div>

				<div class="space-y-2">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<Label>Token Scopes</Label>
						<div class="flex items-center gap-1.5">
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-6 px-2 text-[11px]"
								onclick={() => (selectedScopes = [...READ_ONLY_SCOPES])}
							>
								Read-Only
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-6 px-2 text-[11px]"
								onclick={() => (selectedScopes = [...FULL_ACCESS_SCOPES])}
							>
								Full Read/Write
							</Button>
						</div>
					</div>

					<div class="grid gap-1.5">
						{#each MCP_SCOPE_DESCRIPTIONS as item (item.scope)}
							{@const checked = selectedScopes.includes(item.scope)}
							<label
								class="flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 text-xs transition-colors {checked
									? 'border-primary/50 bg-primary/5'
									: 'border-border hover:bg-muted/40'}"
							>
								<input
									type="checkbox"
									{checked}
									onchange={() => toggleScope(item.scope)}
									class="mt-0.5 size-3.5 rounded accent-primary"
								/>
								<div class="min-w-0 flex-1">
									<div class="flex items-center gap-2">
										<span class="font-medium text-foreground">{item.label}</span>
										<Badge variant="outline" class="h-4 px-1.5 font-mono text-[10px]">
											{item.scope}
										</Badge>
									</div>
									<p class="mt-0.5 text-[11px] text-muted-foreground">{item.description}</p>
								</div>
							</label>
						{/each}
					</div>
				</div>

				<Dialog.Footer>
					<Button type="button" variant="outline" onclick={closeDialog}>Cancel</Button>
					<Button type="submit" disabled={isSubmitting}>
						{isSubmitting ? 'Issuing token...' : 'Generate Token'}
					</Button>
				</Dialog.Footer>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
