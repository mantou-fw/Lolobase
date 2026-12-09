<script lang="ts">
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import { Toaster } from '#lib/components/ui/sonner/index.js';
	import CommandPalette from './CommandPalette.svelte';
	import SidebarNav from './SidebarNav.svelte';
	import TopBar from './TopBar.svelte';

	interface Props {
		children: Snippet;
	}

	let { children }: Props = $props();

	let mobileNavOpen = $state(false);
	let commandOpen = $state(false);

	let isWideWorkspaceRoute = $derived(
		page.url.pathname.startsWith('/_kanban') || page.url.pathname.startsWith('/_notes')
	);
</script>

<div class="flex min-h-screen flex-col bg-background text-foreground">
	<TopBar
		onOpenMobileNav={() => (mobileNavOpen = true)}
		onOpenCommand={() => (commandOpen = true)}
	/>

	<div class="flex min-h-[calc(100vh-3.5rem)] flex-1">
		<div class="hidden w-64 shrink-0 border-r border-sidebar-border lg:block">
			<div class="sticky top-14 h-[calc(100vh-3.5rem)]">
				<SidebarNav />
			</div>
		</div>

		<main class="min-w-0 flex-1 px-4 py-6 sm:px-8">
			<div class="mx-auto w-full {isWideWorkspaceRoute ? 'max-w-[1600px]' : 'max-w-6xl'}">
				{@render children()}
			</div>
		</main>
	</div>
</div>

<Sheet.Root bind:open={mobileNavOpen}>
	<Sheet.Content side="left" class="w-72 p-0">
		<SidebarNav onNavigate={() => (mobileNavOpen = false)} />
	</Sheet.Content>
</Sheet.Root>

<CommandPalette bind:open={commandOpen} />
<Toaster richColors position="bottom-right" />
