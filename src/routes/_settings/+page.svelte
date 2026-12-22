<script lang="ts">
	import { Database, Download, FileText, History, Image, Network, Tags } from '@lucide/svelte';
	import AdminSettingsNav from '#lib/components/layout/AdminSettingsNav.svelte';
	import PassphraseAuthCard from '#lib/components/settings/PassphraseAuthCard.svelte';
	import SettingsForm from '#lib/components/settings/SettingsForm.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import {
		fetchAuthStatus,
		fetchWorkspaceSettings,
		fetchWorkspaceStats
	} from '#lib/remote/settings.remote.js';
</script>

<svelte:head>
	<title>Settings · Wiki KB</title>
</svelte:head>

<div class="space-y-6">
	<AdminSettingsNav />

	<div class="space-y-1">
		<h1 class="text-2xl font-bold tracking-tight">General &amp; Backups</h1>
		<p class="text-sm text-muted-foreground">
			Configure your local SvelteKit + PostgreSQL knowledge base and export portable backups
		</p>
	</div>

	<AsyncBoundary>
		{@const stats = await fetchWorkspaceStats()}
		<div class="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Pages</span>
						<FileText class="size-3.5" />
					</div>
					<p class="mt-1 text-xl font-bold">{stats.pageCount}</p>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Published</span>
						<FileText class="size-3.5" />
					</div>
					<p class="mt-1 text-xl font-bold">{stats.publishedCount}</p>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Versions</span>
						<History class="size-3.5" />
					</div>
					<p class="mt-1 text-xl font-bold">{stats.versionCount}</p>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Tags</span>
						<Tags class="size-3.5" />
					</div>
					<p class="mt-1 text-xl font-bold">{stats.tagCount}</p>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Graph Links</span>
						<Network class="size-3.5" />
					</div>
					<p class="mt-1 text-xl font-bold">{stats.linkCount}</p>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Content class="p-4">
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>Assets</span>
						<Image class="size-3.5" />
					</div>
					<p class="mt-1 text-xl font-bold">{stats.assetCount}</p>
				</Card.Content>
			</Card.Root>
		</div>
	</AsyncBoundary>

	<div class="grid gap-6 lg:grid-cols-2">
		<AsyncBoundary>
			{@const settings = await fetchWorkspaceSettings()}
			<SettingsForm {settings} />
		</AsyncBoundary>

		<div class="space-y-6">
			<AsyncBoundary>
				{@const auth = await fetchAuthStatus()}
				<PassphraseAuthCard {auth} />
			</AsyncBoundary>

			<Card.Root>
				<Card.Header>
					<Card.Title class="flex items-center gap-2 text-base">
						<Database class="size-4 text-muted-foreground" />
						Local PostgreSQL Backup
					</Card.Title>
					<Card.Description>
						Export all pages, version history, and settings as a portable JSON archive
					</Card.Description>
				</Card.Header>
				<Card.Content>
					<Button href="/_api/backup" variant="outline" size="sm" class="gap-1.5" download>
						<Download class="size-4" />
						Download JSON Backup
					</Button>
				</Card.Content>
			</Card.Root>
		</div>
	</div>
</div>
