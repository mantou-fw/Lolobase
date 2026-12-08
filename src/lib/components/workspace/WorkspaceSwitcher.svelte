<script lang="ts">
	import { goto } from '$app/navigation';
	import { Check, ChevronsUpDown, Layers, Plus } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import {
		fetchActiveWorkspace,
		fetchWorkspaces,
		switchWorkspaceCommand
	} from '#lib/remote/workspaces.remote.js';
	import CreateWorkspaceDialog from './CreateWorkspaceDialog.svelte';

	interface Props {
		onNavigate?: () => void;
	}

	let { onNavigate }: Props = $props();

	let createOpen = $state(false);
	let isSwitching = $state(false);

	async function handleSwitch(slug: string, name: string) {
		isSwitching = true;
		try {
			await switchWorkspaceCommand({ slug });
			toast.success(`Switched to ${name}`);
			onNavigate?.();
			await goto('/');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to switch workspace');
		} finally {
			isSwitching = false;
		}
	}
</script>

<AsyncBoundary compact>
	{@const active = await fetchActiveWorkspace()}
	{@const workspaces = await fetchWorkspaces()}

	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					variant="outline"
					size="sm"
					disabled={isSwitching}
					class="h-10 w-full justify-between gap-2 px-2.5 text-left"
				>
					<span class="flex min-w-0 items-center gap-2">
						<span class="shrink-0 text-base leading-none">{active.icon}</span>
						<span class="flex min-w-0 flex-col">
							<span class="truncate text-xs font-semibold leading-tight">{active.name}</span>
							<span class="truncate font-mono text-[10px] leading-tight text-muted-foreground">
								/w/{active.slug}
							</span>
						</span>
					</span>
					<ChevronsUpDown class="size-3.5 shrink-0 text-muted-foreground" />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>

		<DropdownMenu.Content align="start" class="w-60">
			<DropdownMenu.Label class="text-xs text-muted-foreground">
				Workspaces ({workspaces.length})
			</DropdownMenu.Label>
			<DropdownMenu.Separator />

			{#each workspaces as ws (ws.id)}
				<DropdownMenu.Item
					onclick={() => handleSwitch(ws.slug, ws.name)}
					disabled={isSwitching}
					class="flex items-center justify-between gap-2"
				>
					<span class="flex min-w-0 items-center gap-2">
						<span class="text-sm leading-none">{ws.icon}</span>
						<span class="flex min-w-0 flex-col">
							<span class="truncate text-xs font-medium">{ws.name}</span>
							<span class="text-[10px] text-muted-foreground">
								{ws.pageCount} {ws.pageCount === 1 ? 'page' : 'pages'}
							</span>
						</span>
					</span>
					{#if ws.slug === active.slug}
						<Check class="size-3.5 shrink-0 text-primary" />
					{/if}
				</DropdownMenu.Item>
			{/each}

			<DropdownMenu.Separator />
			<DropdownMenu.Item onclick={() => (createOpen = true)}>
				<Plus class="mr-2 size-3.5" />
				New Workspace
			</DropdownMenu.Item>
			<DropdownMenu.Item
				onclick={() => {
					onNavigate?.();
					goto('/_workspaces');
				}}
			>
				<Layers class="mr-2 size-3.5" />
				Manage Workspaces
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</AsyncBoundary>

<CreateWorkspaceDialog bind:open={createOpen} onCreated={() => onNavigate?.()} />
