<script lang="ts">
	import { BookOpen, LogIn, Menu, Search, ShieldAlert, ShieldCheck } from '@lucide/svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import ThemeToggle from '#lib/components/shared/ThemeToggle.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import { fetchActiveWorkspace } from '#lib/remote/workspaces.remote.js';
	import UserAvatarMenu from './UserAvatarMenu.svelte';

	interface Props {
		onOpenMobileNav: () => void;
		onOpenCommand: () => void;
	}

	let { onOpenMobileNav, onOpenCommand }: Props = $props();
</script>

<header
	class="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-background/85 px-4 backdrop-blur-md"
>
	<Button
		variant="ghost"
		size="icon"
		class="size-8 shrink-0 lg:hidden"
		onclick={onOpenMobileNav}
		aria-label="Open navigation menu"
	>
		<Menu class="size-5" />
	</Button>

	<a href="/" class="flex min-w-0 items-center gap-2 font-semibold tracking-tight text-foreground">
		<div
			class="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground"
		>
			<BookOpen class="size-4" />
		</div>
		<AsyncBoundary compact>
			{@const activeWs = await fetchActiveWorkspace()}
			<span class="truncate">{activeWs.name}</span>
			<Badge variant="outline" class="hidden shrink-0 font-mono text-[10px] font-normal sm:inline-flex">
				{activeWs.slug}
			</Badge>
			{#snippet pending()}
				<span>Wiki KB</span>
			{/snippet}
		</AsyncBoundary>
	</a>

	<div class="ml-auto flex shrink-0 items-center gap-2">
		<Button
			variant="outline"
			size="sm"
			onclick={onOpenCommand}
			aria-label="Search workspace"
			class="size-9 justify-between text-muted-foreground sm:h-8 sm:w-60"
		>
			<span class="flex items-center gap-2 text-xs">
				<Search class="size-3.5 shrink-0" />
				<span class="hidden truncate sm:inline">Search workspace</span>
			</span>
			<kbd
				class="pointer-events-none hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium sm:inline-block"
			>
				Ctrl K
			</kbd>
		</Button>

		<AsyncBoundary compact>
			{@const session = await fetchAuthSession()}

			{#if session.passphraseEnabled}
				<a href="/_settings" title="Passphrase lock status" class="inline-flex items-center">
					<Badge variant={session.isPassphraseUnlocked ? 'secondary' : 'destructive'} class="gap-1">
						{#if session.isPassphraseUnlocked}
							<ShieldCheck class="size-3 shrink-0" />
							<span class="hidden md:inline">Unlocked</span>
						{:else}
							<ShieldAlert class="size-3 shrink-0" />
							<span class="hidden md:inline">Locked</span>
						{/if}
					</Badge>
				</a>
			{/if}

			{#if session.user}
				<UserAvatarMenu {session} />
			{:else}
				<Button href="/_auth" variant="ghost" size="sm" class="h-8 gap-1.5 text-xs">
					<LogIn class="size-3.5 shrink-0" />
					<span class="hidden sm:inline">Sign In</span>
				</Button>
			{/if}
			{#snippet pending()}{/snippet}
		</AsyncBoundary>

		<ThemeToggle />
	</div>
</header>
