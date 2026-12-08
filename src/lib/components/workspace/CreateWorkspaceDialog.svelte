<script lang="ts">
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { slugifyTitle } from '#lib/domain/page/page-path.js';
	import { createWorkspaceCommand } from '#lib/remote/workspaces.remote.js';

	interface Props {
		open: boolean;
		onCreated?: (slug: string) => void;
	}

	let { open = $bindable(false), onCreated }: Props = $props();

	const quickIcons = ['📚', '⚙️', '🧠', '🚀', '🧪', '🎨', '💼', '📁', '🌱', '🔒'];

	let name = $state('');
	let slug = $state('');
	let slugManual = $state(false);
	let description = $state('');
	let icon = $state('📚');
	let homePath = $state('home');
	let seedStarterPage = $state(true);
	let isSubmitting = $state(false);

	$effect(() => {
		if (slugManual) return;
		slug = slugifyTitle(name);
	});

	function resetForm() {
		name = '';
		slug = '';
		slugManual = false;
		description = '';
		icon = '📚';
		homePath = 'home';
		seedStarterPage = true;
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (!name.trim() || !slug.trim()) {
			toast.error('Please enter both workspace name and slug');
			return;
		}

		isSubmitting = true;
		try {
			const created = await createWorkspaceCommand({
				slug: slug.trim(),
				name: name.trim(),
				description: description.trim(),
				icon: icon.trim() || '📚',
				homePath: homePath.trim() || 'home',
				seedStarterPage
			});
			open = false;
			resetForm();
			toast.success(`Created and switched to "${created.name}"`);
			onCreated?.(created.slug);
			await goto('/');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to create workspace');
		} finally {
			isSubmitting = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Create New Workspace</Dialog.Title>
			<Dialog.Description>
				Each workspace has its own isolated pages, folder tree, tags, graph, and local assets.
			</Dialog.Description>
		</Dialog.Header>

		<form onsubmit={handleSubmit} class="space-y-4">
			<div class="space-y-1.5">
				<Label for="ws-name">Workspace Name</Label>
				<Input id="ws-name" bind:value={name} placeholder="Engineering Docs" required />
			</div>

			<div class="space-y-1.5">
				<Label for="ws-slug">URL Slug</Label>
				<div class="flex items-center">
					<span
						class="flex h-9 items-center rounded-l-md border border-r-0 border-input bg-muted px-2.5 font-mono text-xs text-muted-foreground"
					>
						/w/
					</span>
					<Input
						id="ws-slug"
						bind:value={slug}
						oninput={() => (slugManual = true)}
						placeholder="engineering"
						class="rounded-l-none font-mono text-sm"
						required
					/>
				</div>
			</div>

			<div class="space-y-1.5">
				<Label for="ws-desc">Description</Label>
				<Input
					id="ws-desc"
					bind:value={description}
					placeholder="Runbooks, RFCs, and system notes"
				/>
			</div>

			<div class="space-y-1.5">
				<Label for="ws-icon">Icon</Label>
				<div class="flex items-center gap-2">
					<Input id="ws-icon" bind:value={icon} class="w-16 text-center text-base" />
					<div class="flex flex-wrap gap-1">
						{#each quickIcons as emoji (emoji)}
							<button
								type="button"
								onclick={() => (icon = emoji)}
								class="flex size-7 items-center justify-center rounded border border-border text-sm hover:bg-muted"
							>
								{emoji}
							</button>
						{/each}
					</div>
				</div>
			</div>

			<div class="flex items-center justify-between rounded-md border border-border px-3 py-2">
				<div>
					<p class="text-xs font-medium">Seed starter Home page</p>
					<p class="text-[11px] text-muted-foreground">
						Creates <code class="font-mono">/{homePath || 'home'}</code> automatically
					</p>
				</div>
				<Switch bind:checked={seedStarterPage} />
			</div>

			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={isSubmitting}>
					{isSubmitting ? 'Creating...' : 'Create Workspace'}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
