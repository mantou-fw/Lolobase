<script lang="ts">
	import { page } from '$app/state';
</script>

<svelte:head>
	<title>Not Found</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center px-4 py-20 text-center">
	<p class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Documentation</p>
	<h1 class="mt-2 text-3xl font-bold tracking-tight text-foreground">
		{page.status === 404 ? 'Page not found' : 'Unable to load documentation'}
	</h1>
	<p class="mt-2 text-sm text-muted-foreground">
		The requested page is not available in this public documentation workspace.
	</p>
	<p class="mt-6 font-mono text-xs text-muted-foreground">Status {page.status}</p>
</div>
