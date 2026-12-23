<script lang="ts">
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import { BookOpen, ExternalLink, Menu, Search } from '@lucide/svelte';
	import ThemeToggle from '#lib/components/shared/ThemeToggle.svelte';
	import PublicSearchModal from '#lib/components/docs/PublicSearchModal.svelte';
	import ReaderAssistant from '#lib/components/docs/ReaderAssistant.svelte';
	import type { PublicDocsShell } from '#lib/domain/docs/public-docs.types.js';

	interface Props {
		shell: PublicDocsShell;
		workspaceSlug: string;
		isAuthenticated?: boolean;
		readerEnabled?: boolean;
		readerMaxQuestionChars?: number;
		children: Snippet;
	}

	let {
		shell,
		workspaceSlug,
		isAuthenticated = false,
		readerEnabled = false,
		readerMaxQuestionChars = 1000,
		children
	}: Props = $props();

	let currentPath = $derived(page.url.pathname);
	let versionQuery = $derived(page.url.searchParams.get('version') ?? '');
	let currentVersionId = $derived(
		shell.versions.find((version) => version.id === versionQuery)?.id ??
			shell.versions.find((version) => version.isDefault)?.id ??
			shell.versions[0]?.id ??
			''
	);

	function encodePath(pagePath: string): string {
		return pagePath
			.split('/')
			.filter(Boolean)
			.map((segment) => encodeURIComponent(segment))
			.join('/');
	}

	function docsHref(pagePath: string, version = versionQuery || currentVersionId): string {
		const basePath = `/w/${encodeURIComponent(workspaceSlug)}/${encodePath(pagePath)}`;
		return version ? `${basePath}?version=${encodeURIComponent(version)}` : basePath;
	}

	let homeHref = $derived(`/w/${encodeURIComponent(workspaceSlug)}`);

	function isActive(pagePath: string): boolean {
		return currentPath === `/w/${encodeURIComponent(workspaceSlug)}/${encodePath(pagePath)}`;
	}

	let allNavGroups = $derived(
		shell.groups.length > 0
			? shell.groups
			: shell.tabs.flatMap((tab) => tab.groups)
	);

	let searchOpen = $state(false);

	/** Page path relative to the workspace base ('' for the workspace root). */
	let currentPagePath = $derived.by(() => {
		const prefix = `/w/${encodeURIComponent(workspaceSlug)}/`;
		if (!currentPath.startsWith(prefix)) return '';
		try {
			return currentPath
				.slice(prefix.length)
				.split('/')
				.filter(Boolean)
				.map((segment) => decodeURIComponent(segment))
				.join('/');
		} catch {
			return '';
		}
	});

	/** Manifest navigation tab owning the current page, if any (search context). */
	let currentTab = $derived.by(() => {
		if (!currentPagePath) return '';
		for (const tab of shell.tabs) {
			const paths = [
				...tab.pages.map((entry) => entry.path),
				...tab.groups.flatMap((group) => group.pages.map((entry) => entry.path))
			];
			if (paths.includes(currentPagePath)) return tab.title;
		}
		return '';
	});
</script>

{#snippet navLinks()}
	{#if shell.tabs.length > 0}
		<div class="mb-4 space-y-1.5">
			<p class="px-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Tabs</p>
			<div class="flex flex-wrap gap-1 px-1">
				{#each shell.tabs as tab (tab.title)}
					{@const firstPage = tab.pages[0]?.path ?? tab.groups[0]?.pages[0]?.path ?? ''}
					{#if firstPage}
						<a
							href={docsHref(firstPage)}
							class="rounded-md px-2 py-1 text-xs font-medium transition-colors {currentPath ===
							`/w/${encodeURIComponent(workspaceSlug)}/${encodePath(firstPage)}`
								? 'bg-primary text-primary-foreground'
								: 'bg-muted/50 text-muted-foreground hover:text-foreground'}"
						>
							{tab.title}
						</a>
					{/if}
				{/each}
			</div>
		</div>
	{/if}

	{#each allNavGroups as group (group.title)}
		<div class="mb-5 space-y-1">
			<p class="px-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
				{group.title}
			</p>
			<ul class="space-y-0.5">
				{#each group.pages as item (item.path)}
					<li>
						<a
							href={docsHref(item.path)}
							aria-current={isActive(item.path) ? 'page' : undefined}
							class="block rounded-md px-2 py-1.5 text-sm transition-colors {isActive(item.path)
								? 'bg-primary/10 font-medium text-primary'
								: 'text-muted-foreground hover:bg-muted hover:text-foreground'}"
						>
							{item.title || item.path}
						</a>
					</li>
				{/each}
			</ul>
		</div>
	{/each}

	{#if allNavGroups.length === 0}
		<p class="px-2 py-3 text-xs text-muted-foreground">No public documentation pages yet.</p>
	{/if}
{/snippet}

<div
	class="min-h-screen bg-background text-foreground"
	style:--docs-primary={shell.branding.colors.primary}
	style:--docs-accent={shell.branding.colors.accent}
	style:--docs-bg={shell.branding.colors.background}
	style:--docs-text={shell.branding.colors.text}
>
	<header
		class="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-background/90 px-4 backdrop-blur-md sm:px-6"
	>
		<details class="relative lg:hidden">
			<summary
				class="flex size-8 cursor-pointer list-none items-center justify-center rounded-md border border-border bg-background text-foreground"
				aria-label="Open documentation navigation"
			>
				<Menu class="size-4" />
			</summary>
			<div
				class="absolute top-10 left-0 z-40 max-h-[70vh] w-72 overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
			>
				{@render navLinks()}
			</div>
		</details>

		<a
			href={homeHref}
			class="flex min-w-0 items-center gap-2 font-semibold tracking-tight text-foreground"
		>
			{#if shell.branding.logo}
				<img
					src={shell.branding.logo}
					alt={`${shell.branding.name} logo`}
					class="size-7 shrink-0 rounded object-contain"
				/>
			{:else}
				<div
					class="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground"
					style:background-color={shell.branding.colors.primary}
				>
					<BookOpen class="size-4" />
				</div>
			{/if}
			<span class="truncate">{shell.branding.name}</span>
		</a>

		<div class="ml-auto flex shrink-0 items-center gap-2">
			<button
				type="button"
				class="flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
				aria-haspopup="dialog"
				aria-keyshortcuts="Control+K Meta+K"
				aria-label="Search public documentation"
				onclick={() => (searchOpen = true)}
			>
				<Search class="size-3.5" />
				<span class="hidden lg:inline">Search docs...</span>
				<kbd
					class="hidden rounded border border-border bg-muted px-1 py-0.5 text-[10px] sm:inline"
				>
					⌘K
				</kbd>
			</button>
			{#if shell.versions.length > 0}
				<nav aria-label="Documentation versions" class="flex items-center gap-1">
					{#each shell.versions as version (version.id)}
						<a
							href={`${currentPath}?version=${encodeURIComponent(version.id)}`}
							aria-current={currentVersionId === version.id ? 'true' : undefined}
							class="rounded-md border px-2 py-1 text-xs font-medium transition-colors {currentVersionId ===
							version.id
								? 'border-primary/50 bg-primary/10 text-primary'
								: 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'}"
							title={version.label}
						>
							{version.label}
						</a>
					{/each}
				</nav>
			{/if}
			<ThemeToggle />
		</div>
	</header>

	<div class="mx-auto flex w-full max-w-7xl gap-8 px-4 sm:px-6 lg:px-8">
		<aside class="hidden w-64 shrink-0 lg:block" aria-label="Documentation navigation">
			<div class="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto py-8">
				{@render navLinks()}
			</div>
		</aside>
		<main class="min-w-0 flex-1 py-8">
			{@render children()}
		</main>
	</div>

	<footer class="border-t border-border px-4 py-6 text-xs text-muted-foreground sm:px-6">
		<div class="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-2">
			<span>{shell.branding.name} ? Public Documentation</span>
			<div class="flex flex-wrap items-center gap-4">
				<a href="/llms.txt" class="hover:text-foreground">llms.txt</a>
				<a href="/sitemap.xml" class="hover:text-foreground">Sitemap</a>
				{#if !isAuthenticated}
					<a href="/_auth" class="inline-flex items-center gap-1 hover:text-foreground">
						Sign in <ExternalLink class="size-3" />
					</a>
				{/if}
			</div>
		</div>
	</footer>

	<PublicSearchModal
		workspaceSlug={workspaceSlug}
		version={versionQuery || currentVersionId}
		tab={currentTab}
		bind:open={searchOpen}
	/>

	<ReaderAssistant {workspaceSlug} enabled={readerEnabled} maxQuestionChars={readerMaxQuestionChars} />
</div>
