<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { ChevronDown, LogOut, UserRound } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import type { AuthSessionState } from '#lib/domain/auth/auth.types.js';
	import { signOutUserCommand } from '#lib/remote/auth.remote.js';
	import { getVisibleAdminNavItems } from './admin-nav.js';

	interface Props {
		session: AuthSessionState;
	}

	let { session }: Props = $props();
	let isSigningOut = $state(false);

	let adminItems = $derived(getVisibleAdminNavItems(session.role));

	async function handleSignOut() {
		isSigningOut = true;
		try {
			await signOutUserCommand();
			await invalidateAll();
			toast.success('Signed out');
			await goto('/_auth?mode=signup');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to sign out');
		} finally {
			isSigningOut = false;
		}
	}
</script>

{#if session.user}
	{@const user = session.user}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<button
					{...props}
					type="button"
					class="inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border border-border bg-card px-2.5 text-xs transition-colors hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
					title={`Account & Admin Settings (${user.name})`}
					aria-label="Open account and admin settings menu"
				>
					<span
						class="flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
						style:background-color={user.avatarColor}
					>
						{user.name.slice(0, 2).toUpperCase()}
					</span>
					<span class="hidden max-w-24 truncate font-medium sm:inline">{user.name}</span>
					<ChevronDown class="size-3.5 shrink-0 text-muted-foreground" />
				</button>
			{/snippet}
		</DropdownMenu.Trigger>

		<DropdownMenu.Content align="end" class="w-60">
			<DropdownMenu.Label class="font-normal">
				<div class="flex flex-col space-y-1">
					<div class="flex items-center justify-between gap-2">
						<span class="truncate text-sm font-medium leading-none">{user.name}</span>
						<Badge variant="secondary" class="h-4 px-1.5 text-[10px] capitalize">
							{session.role?.name ?? user.role}
						</Badge>
					</div>
					<span class="truncate text-xs leading-none text-muted-foreground">
						{user.email}
					</span>
				</div>
			</DropdownMenu.Label>

			<DropdownMenu.Separator />

			<DropdownMenu.Group>
				<DropdownMenu.Item onclick={() => goto('/_auth')}>
					<UserRound class="mr-2 size-4" />
					<span>Account &amp; Profile</span>
				</DropdownMenu.Item>
			</DropdownMenu.Group>

			{#if adminItems.length > 0}
				<DropdownMenu.Separator />
				<DropdownMenu.Group>
					<DropdownMenu.GroupHeading class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
						Admin Settings
					</DropdownMenu.GroupHeading>
					{#each adminItems as item (item.href)}
						{@const Icon = item.icon}
						<DropdownMenu.Item onclick={() => goto(item.href)}>
							<Icon class="mr-2 size-4" />
							<span>{item.label}</span>
						</DropdownMenu.Item>
					{/each}
				</DropdownMenu.Group>
			{/if}

			<DropdownMenu.Separator />

			<DropdownMenu.Item
				onclick={handleSignOut}
				disabled={isSigningOut}
				class="text-destructive focus:bg-destructive/10 focus:text-destructive"
			>
				<LogOut class="mr-2 size-4" />
				<span>{isSigningOut ? 'Signing out...' : 'Sign Out'}</span>
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/if}
