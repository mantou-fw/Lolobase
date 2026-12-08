<script lang="ts">
	import { page } from '$app/state';
	import {
		Ban,
		Check,
		Clock,
		Copy,
		KeyRound,
		Lock,
		Plug,
		Plus,
		Trash2,
		Wrench
	} from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AdminSettingsNav from '#lib/components/layout/AdminSettingsNav.svelte';
	import CreateMcpTokenDialog from '#lib/components/mcp/CreateMcpTokenDialog.svelte';
	import McpAgentSkillCard from '#lib/components/mcp/McpAgentSkillCard.svelte';
	import McpConnectSnippets from '#lib/components/mcp/McpConnectSnippets.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import type { McpTokenStatus } from '#lib/domain/mcp/mcp.types.js';
	import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import {
		deleteMcpTokenCommand,
		fetchMcpTokens,
		fetchMcpToolCatalog,
		revokeMcpTokenCommand
	} from '#lib/remote/mcp.remote.js';
	import { fetchActiveWorkspace, fetchWorkspaces } from '#lib/remote/workspaces.remote.js';

	let createDialogOpen = $state(false);
	let busyTokenId = $state<string | null>(null);
	let copiedEndpoint = $state(false);

	let mcpEndpointUrl = $derived(`${page.url.origin}/_mcp`);

	function formatTimestamp(iso: string | null): string {
		if (!iso) return 'Never';
		const date = new Date(iso);
		return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
	}

	function statusBadgeClass(status: McpTokenStatus): string {
		if (status === 'active') {
			return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
		}
		if (status === 'expired') {
			return 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300';
		}
		return 'border-destructive/40 bg-destructive/10 text-destructive';
	}

	async function copyEndpointUrl() {
		try {
			await navigator.clipboard.writeText(mcpEndpointUrl);
			copiedEndpoint = true;
			toast.success('Copied MCP endpoint URL');
			setTimeout(() => {
				copiedEndpoint = false;
			}, 1800);
		} catch {
			toast.error('Unable to copy endpoint URL');
		}
	}

	async function handleRevoke(id: string, name: string) {
		busyTokenId = id;
		try {
			await revokeMcpTokenCommand({ id });
			toast.success(`Revoked token "${name}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to revoke token');
		} finally {
			busyTokenId = null;
		}
	}

	async function handleDelete(id: string, name: string) {
		busyTokenId = id;
		try {
			await deleteMcpTokenCommand({ id });
			toast.success(`Deleted token "${name}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete token');
		} finally {
			busyTokenId = null;
		}
	}
</script>

<svelte:head>
	<title>MCP & Access Tokens · Wiki KB</title>
</svelte:head>

<AsyncBoundary>
	{@const session = await fetchAuthSession()}

	{#if !hasPermission(session.role, 'mcp:use')}
		<EmptyState
			icon={Lock}
			title="MCP Permission Required"
			description="Your current RBAC role does not hold the mcp:use permission required to issue MCP personal access tokens."
		>
			{#snippet action()}
				<Button href="/" variant="outline">Back to Home</Button>
			{/snippet}
		</EmptyState>
	{:else}
		{@const tokens = await fetchMcpTokens()}
		{@const tools = await fetchMcpToolCatalog()}
		{@const workspaces = await fetchWorkspaces()}
		{@const activeWorkspace = await fetchActiveWorkspace()}

		<div class="space-y-6">
			<AdminSettingsNav />

			<div class="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
				<div class="space-y-1">
					<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
						<KeyRound class="size-6 shrink-0 text-muted-foreground" />
						<span>MCP &amp; Access Tokens</span>
					</h1>
					<p class="text-sm text-muted-foreground">
						Issue scoped, expiring personal access tokens to connect Claude Code, Cursor, VS Code, or custom agents to your local Wiki KB via Streamable HTTP MCP.
					</p>
				</div>

				<div class="flex flex-wrap items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						class="gap-1.5 font-mono text-xs"
						onclick={copyEndpointUrl}
						title="Copy MCP endpoint URL"
					>
						{#if copiedEndpoint}
							<Check class="size-3.5 text-emerald-600" />
						{:else}
							<Copy class="size-3.5 text-muted-foreground" />
						{/if}
						<span>/_mcp</span>
					</Button>

					<Button size="sm" class="gap-1.5" onclick={() => (createDialogOpen = true)}>
						<Plus class="size-4" />
						<span>New MCP Token</span>
					</Button>
				</div>
			</div>

			<Card.Root>
				<Card.Header>
					<Card.Title class="flex items-center justify-between gap-2 text-base">
						<span>Issued Tokens ({tokens.length})</span>
						<span class="text-xs font-normal text-muted-foreground">
							SHA-256 hashed · Enforces expiration, scopes &amp; owner RBAC
						</span>
					</Card.Title>
				</Card.Header>
				<Card.Content>
					{#if tokens.length === 0}
						<EmptyState
							icon={KeyRound}
							title="No MCP tokens issued yet"
							description="Generate a scoped personal access token with an expiration time to connect your AI tools to this knowledge base."
						>
							{#snippet action()}
								<Button onclick={() => (createDialogOpen = true)} class="gap-1.5">
									<Plus class="size-4" />
									<span>Create MCP Token</span>
								</Button>
							{/snippet}
						</EmptyState>
					{:else}
						<div class="divide-y divide-border rounded-lg border border-border">
							{#each tokens as token (token.id)}
								<div class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
									<div class="min-w-0 space-y-1.5">
										<div class="flex flex-wrap items-center gap-2">
											<span class="font-medium text-foreground">{token.name}</span>
											<Badge variant="outline" class="capitalize {statusBadgeClass(token.status)}">
												{token.status}
											</Badge>
											<Badge variant="secondary" class="font-mono text-[11px]">
												{token.keyPrefix}••••{token.keyTail}
											</Badge>
											<Badge variant="outline" class="font-mono text-[11px]">
												ws:{token.workspaceId}
											</Badge>
											{#if session.user && token.ownerId !== session.user.id}
												<Badge variant="outline" class="text-[11px]">
													Owner: {token.ownerName}
												</Badge>
											{/if}
										</div>

										<div class="flex flex-wrap gap-1">
											{#each token.scopes as scope (scope)}
												<Badge variant="outline" class="h-5 px-1.5 font-mono text-[10px] text-muted-foreground">
													{scope}
												</Badge>
											{/each}
										</div>

										<div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
											<span class="inline-flex items-center gap-1">
												<Clock class="size-3.5 shrink-0" />
												<span>Expires: {formatTimestamp(token.expiresAt)}</span>
											</span>
											<span>Last used: {formatTimestamp(token.lastUsedAt)}</span>
											<span>Created: {formatTimestamp(token.createdAt)}</span>
										</div>
									</div>

									<div class="flex shrink-0 items-center gap-1.5">
										{#if token.status === 'active'}
											<Button
												type="button"
												variant="outline"
												size="sm"
												class="h-8 gap-1.5 text-xs"
												disabled={busyTokenId === token.id}
												onclick={() => handleRevoke(token.id, token.name)}
											>
												<Ban class="size-3.5" />
												<span>Revoke</span>
											</Button>
										{/if}
										<Button
											type="button"
											variant="ghost"
											size="sm"
											class="h-8 gap-1.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
											disabled={busyTokenId === token.id}
											onclick={() => handleDelete(token.id, token.name)}
										>
											<Trash2 class="size-3.5" />
											<span>Delete</span>
										</Button>
									</div>
								</div>
							{/each}
						</div>
					{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header>
					<Card.Title class="flex items-center gap-2 text-base">
						<Plug class="size-4 text-muted-foreground" />
						<span>Connect an MCP Client</span>
					</Card.Title>
					<Card.Description>
						Endpoint: <code class="font-mono text-xs text-foreground">{mcpEndpointUrl}</code> · Replace the placeholder with a newly generated token.
					</Card.Description>
				</Card.Header>
				<Card.Content>
					<McpConnectSnippets />
				</Card.Content>
			</Card.Root>

			<McpAgentSkillCard />

			<Card.Root>
				<Card.Header>
					<Card.Title class="flex items-center gap-2 text-base">
						<Wrench class="size-4 text-muted-foreground" />
						<span>Available MCP Tools ({tools.length})</span>
					</Card.Title>
					<Card.Description>
						Each token only sees and invokes tools permitted by both its scopes and your live RBAC role.
					</Card.Description>
				</Card.Header>
				<Card.Content>
					<div class="grid gap-3 md:grid-cols-2">
						{#each tools as tool (tool.name)}
							<div class="space-y-1.5 rounded-lg border border-border bg-muted/15 p-3">
								<div class="flex items-center justify-between gap-2">
									<code class="font-mono text-xs font-semibold text-foreground">{tool.name}</code>
									<Badge variant={tool.readOnly ? 'secondary' : 'outline'} class="text-[10px]">
										{tool.readOnly ? 'Read-Only' : 'Write'}
									</Badge>
								</div>
								<p class="text-xs text-muted-foreground">{tool.description}</p>
								<div class="flex flex-wrap gap-1 pt-0.5">
									{#each tool.requiredScopes as scope (scope)}
										<Badge variant="outline" class="h-4 px-1.5 font-mono text-[10px] text-muted-foreground">
											{scope}
										</Badge>
									{/each}
								</div>
							</div>
						{/each}
					</div>
				</Card.Content>
			</Card.Root>
		</div>

		<CreateMcpTokenDialog
			bind:open={createDialogOpen}
			{workspaces}
			defaultWorkspaceSlug={activeWorkspace.slug}
		/>
	{/if}
</AsyncBoundary>
