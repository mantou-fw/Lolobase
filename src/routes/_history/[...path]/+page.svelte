<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { ArrowLeft, History } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import VersionDiffView from '#lib/components/history/VersionDiffView.svelte';
	import VersionList from '#lib/components/history/VersionList.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import PageNotFoundPrompt from '#lib/components/wiki/PageNotFoundPrompt.svelte';
	import { computeLineDiff, summarizeDiff } from '#lib/domain/page/page-diff.js';
	import { normalizePagePath } from '#lib/domain/page/page-path.js';
	import type { PageVersion } from '#lib/domain/page/page.types.js';
	import { fetchPageHistory, restoreVersionCommand } from '#lib/remote/versions.remote.js';

	let normalizedPath = $derived(normalizePagePath(page.params.path ?? ''));
	let selectedVersionId = $state('');
	let compareVersionId = $state('');
	let isRestoring = $state(false);

	async function handleRestore(version: PageVersion) {
		isRestoring = true;
		try {
			const res = await restoreVersionCommand({
				path: normalizedPath,
				versionId: version.id
			});
			await fetchPageHistory(normalizedPath).refresh();
			toast.success(`Restored v${res.restoredVersionNumber} as v${res.newVersionNumber}`);
			await goto(`/${res.path}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to restore version');
		} finally {
			isRestoring = false;
		}
	}
</script>

<svelte:head>
	<title>History · /{normalizedPath} · Lolobase</title>
</svelte:head>

<AsyncBoundary>
	{@const bundle = await fetchPageHistory(normalizedPath)}
	{#if !bundle}
		<PageNotFoundPrompt path={normalizedPath} />
	{:else if bundle.versions.length === 0}
		<EmptyState
			icon={History}
			title="No versions recorded"
			description="Edit and save this page to start building revision history."
		/>
	{:else}
		{@const activeVersion =
			bundle.versions.find((v) => v.id === selectedVersionId) ?? bundle.versions[0]}
		{@const fallbackBase = bundle.versions[1] ?? bundle.versions[0]}
		{@const baseVersion =
			bundle.versions.find((v) => v.id === compareVersionId) ?? fallbackBase}
		{@const diffLines = computeLineDiff(baseVersion.content, activeVersion.content)}
		{@const diffSummary = summarizeDiff(diffLines)}

		<div class="space-y-6">
			<div class="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
				<div class="flex items-center gap-3">
					<Button href={`/${bundle.pagePath}`} variant="ghost" size="sm" class="gap-1.5">
						<ArrowLeft class="size-4" />
						Back to Page
					</Button>
					<div>
						<h1 class="text-xl font-bold tracking-tight">Version History · {bundle.pageTitle}</h1>
						<p class="font-mono text-xs text-muted-foreground">/{bundle.pagePath}</p>
					</div>
				</div>
			</div>

			<div class="grid gap-6 lg:grid-cols-[320px_1fr]">
				<VersionList
					versions={bundle.versions}
					selectedVersionId={activeVersion.id}
					compareVersionId={baseVersion.id}
					isLocked={bundle.isLocked}
					{isRestoring}
					onSelectVersion={(id) => (selectedVersionId = id)}
					onSelectCompare={(id) => (compareVersionId = id)}
					onRestore={handleRestore}
				/>

				<div class="min-w-0 space-y-4">
					<VersionDiffView
						lines={diffLines}
						summary={diffSummary}
						fromLabel={`v${baseVersion.versionNumber}`}
						toLabel={`v${activeVersion.versionNumber}`}
					/>
				</div>
			</div>
		</div>
	{/if}
</AsyncBoundary>
