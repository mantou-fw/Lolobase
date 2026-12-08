<script lang="ts">
	import { page } from '$app/state';
	import { SlidersHorizontal } from '@lucide/svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { fetchAuthSession } from '#lib/remote/auth.remote.js';
	import { getVisibleAdminNavItems } from './admin-nav.js';

	function isActive(href: string): boolean {
		const pathname = page.url.pathname;
		return pathname === href || pathname.startsWith(`${href}/`);
	}
</script>

<AsyncBoundary compact>
	{@const session = await fetchAuthSession()}
	{@const items = getVisibleAdminNavItems(session.role)}

	<div class="space-y-2 border-b border-border pb-3">
		<div class="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
			<SlidersHorizontal class="size-3.5 shrink-0" />
			<span>Admin Settings</span>
		</div>

		<nav class="flex flex-wrap items-center gap-1.5" aria-label="Admin settings navigation">
			{#each items as item (item.href)}
				{@const Icon = item.icon}
				<a
					href={item.href}
					class="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors {isActive(
						item.href
					)
						? 'border-primary/40 bg-primary/10 text-foreground'
						: 'border-transparent bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'}"
				>
					<Icon class="size-3.5 shrink-0" />
					<span>{item.label}</span>
				</a>
			{/each}
		</nav>
	</div>
	{#snippet pending()}{/snippet}
</AsyncBoundary>
