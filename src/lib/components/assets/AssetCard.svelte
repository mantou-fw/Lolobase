<script lang="ts">
	import { Copy, ExternalLink, FileText, Trash2 } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import type { AssetItem } from '#lib/domain/asset/asset.types.js';
	import { formatBytes, formatRelativeDate } from '#lib/domain/format.js';
	import { deleteAssetCommand } from '#lib/remote/assets.remote.js';

	interface Props {
		asset: AssetItem;
	}

	let { asset }: Props = $props();
	let isDeleting = $state(false);

	async function copyMarkdownSnippet() {
		const snippet =
			asset.kind === 'image'
				? `![${asset.fileName}](${asset.url})`
				: `[${asset.fileName}](${asset.url})`;
		await navigator.clipboard.writeText(snippet);
		toast.success('Copied Markdown link to clipboard');
	}

	async function handleDelete() {
		isDeleting = true;
		try {
			await deleteAssetCommand({ id: asset.id });
			toast.success(`Deleted ${asset.fileName}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete asset');
		} finally {
			isDeleting = false;
		}
	}
</script>

<Card.Root class="overflow-hidden">
	<div class="flex h-36 items-center justify-center bg-muted/40">
		{#if asset.kind === 'image'}
			<img src={asset.url} alt={asset.fileName} class="h-full w-full object-cover" loading="lazy" />
		{:else}
			<FileText class="size-10 text-muted-foreground" />
		{/if}
	</div>
	<Card.Content class="space-y-2.5 p-3.5">
		<div class="min-w-0">
			<p class="truncate text-sm font-medium" title={asset.fileName}>{asset.fileName}</p>
			<div class="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
				<Badge variant="secondary" class="text-[10px] capitalize">{asset.kind}</Badge>
				<span>{formatBytes(asset.sizeBytes)}</span>
				<span>· {formatRelativeDate(asset.createdAt)}</span>
			</div>
		</div>

		<div class="flex items-center gap-1.5">
			<Button variant="outline" size="sm" class="h-7 flex-1 gap-1 text-xs" onclick={copyMarkdownSnippet}>
				<Copy class="size-3" />
				Copy MD
			</Button>
			<Button
				href={asset.url}
				target="_blank"
				rel="noopener noreferrer"
				variant="ghost"
				size="icon"
				class="size-7"
				aria-label="Open asset"
			>
				<ExternalLink class="size-3.5" />
			</Button>
			<Button
				variant="ghost"
				size="icon"
				class="size-7 text-destructive hover:text-destructive"
				disabled={isDeleting}
				onclick={handleDelete}
				aria-label="Delete asset"
			>
				<Trash2 class="size-3.5" />
			</Button>
		</div>
	</Card.Content>
</Card.Root>
