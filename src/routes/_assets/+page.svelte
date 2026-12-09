<script lang="ts">
	import { Image } from '@lucide/svelte';
	import AssetCard from '#lib/components/assets/AssetCard.svelte';
	import AssetUploadDropzone from '#lib/components/assets/AssetUploadDropzone.svelte';
	import AdminSettingsNav from '#lib/components/layout/AdminSettingsNav.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { fetchAssets } from '#lib/remote/assets.remote.js';
</script>

<svelte:head>
	<title>Assets · Lolobase</title>
</svelte:head>

<div class="space-y-6">
	<AdminSettingsNav />

	<div class="space-y-1">
		<h1 class="text-2xl font-bold tracking-tight">Local Assets</h1>
		<p class="text-sm text-muted-foreground">
			Upload images and documents locally, then paste the Markdown snippet into any wiki page
		</p>
	</div>

	<AssetUploadDropzone />

	<AsyncBoundary>
		{@const assets = await fetchAssets()}
		{#if assets.length === 0}
			<EmptyState
				icon={Image}
				title="No assets uploaded yet"
				description="Drop an image or document above to store it locally and index it in SurrealDB."
			/>
		{:else}
			<div class="grid gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
				{#each assets as asset (asset.id)}
					<AssetCard {asset} />
				{/each}
			</div>
		{/if}
	</AsyncBoundary>
</div>
