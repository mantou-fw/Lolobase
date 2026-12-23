<script lang="ts">
	import './layout.css';
	import { page } from '$app/state';
	import { BookOpen } from '@lucide/svelte';
	import { ModeWatcher } from 'mode-watcher';
	import favicon from '#lib/assets/favicon.svg';
	import AppShell from '#lib/components/layout/AppShell.svelte';
	import ThemeToggle from '#lib/components/shared/ThemeToggle.svelte';
	import { Toaster } from '#lib/components/ui/sonner/index.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
	let isDocsRoute = $derived(page.url.pathname === '/w' || page.url.pathname.startsWith('/w/'));
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Wiki KB</title>
</svelte:head>

<ModeWatcher disableHeadScriptInjection />

{#if isDocsRoute}
	{@render children()}
{:else if data.isAuthenticated}
	<AppShell>
		{@render children()}
	</AppShell>
{:else}
	<div class="flex min-h-screen flex-col bg-background text-foreground">
		<header class="flex h-14 items-center justify-between border-b border-border px-6">
			<div class="flex items-center gap-2 font-semibold tracking-tight">
				<div
					class="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground"
				>
					<BookOpen class="size-4" />
				</div>
				<span>Wiki KB</span>
			</div>
			<ThemeToggle />
		</header>
		<main class="flex flex-1 items-center justify-center px-4 py-10">
			<div class="w-full max-w-md">
				{@render children()}
			</div>
		</main>
	</div>
	<Toaster richColors position="bottom-right" />
{/if}
