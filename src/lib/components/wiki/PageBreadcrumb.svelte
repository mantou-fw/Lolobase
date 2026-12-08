<script lang="ts">
	import { Home } from '@lucide/svelte';
	import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';
	import { buildBreadcrumbs } from '#lib/domain/page/page-path.js';

	interface Props {
		path: string;
	}

	let { path }: Props = $props();
	let items = $derived(buildBreadcrumbs(path));
</script>

<Breadcrumb.Root class="mb-4">
	<Breadcrumb.List>
		<Breadcrumb.Item>
			<Breadcrumb.Link href="/" class="flex items-center gap-1">
				<Home class="size-3.5" />
				<span class="sr-only">Home</span>
			</Breadcrumb.Link>
		</Breadcrumb.Item>
		{#each items as item (item.path)}
			<Breadcrumb.Separator />
			<Breadcrumb.Item>
				{#if item.isLast}
					<Breadcrumb.Page>{item.label}</Breadcrumb.Page>
				{:else}
					<Breadcrumb.Link href={`/${item.path}`}>{item.label}</Breadcrumb.Link>
				{/if}
			</Breadcrumb.Item>
		{/each}
	</Breadcrumb.List>
</Breadcrumb.Root>
