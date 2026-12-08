<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { normalizePagePath, slugifyTitle } from '#lib/domain/page/page-path.js';
	import { createFolderCommand } from '#lib/remote/folders.remote.js';

	interface Props {
		open: boolean;
		parentPath?: string;
		onCreated?: (path: string) => void;
	}

	let { open = $bindable(false), parentPath = '', onCreated }: Props = $props();

	const quickIcons = ['📁', '📚', '⚙️', '🗂️', '🧭', '🧪', '📝', '🏗️'];

	let label = $state('');
	let folderPath = $state('');
	let pathManual = $state(false);
	let icon = $state('');
	let isSubmitting = $state(false);

	$effect(() => {
		if (!open) return;
		if (pathManual) return;
		const slug = slugifyTitle(label);
		const prefix = normalizePagePath(parentPath);
		folderPath = prefix ? (slug ? `${prefix}/${slug}` : `${prefix}/`) : slug;
	});

	function resetForm() {
		label = '';
		folderPath = normalizePagePath(parentPath);
		pathManual = false;
		icon = '';
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		const normalized = normalizePagePath(folderPath);
		if (!normalized) {
			toast.error('Please enter a valid folder path');
			return;
		}

		isSubmitting = true;
		try {
			const created = await createFolderCommand({
				path: normalized,
				label: label.trim(),
				icon: icon.trim()
			});
			open = false;
			resetForm();
			toast.success(`Created folder /${created.path}`);
			onCreated?.(created.path);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to create folder');
		} finally {
			isSubmitting = false;
		}
	}
</script>

<Dialog.Root
	bind:open
	onOpenChange={(isOpen) => {
		if (isOpen) resetForm();
	}}
>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Create New Folder</Dialog.Title>
			<Dialog.Description>
				Organize your wiki hierarchy. Folders can hold nested subfolders and pages.
			</Dialog.Description>
		</Dialog.Header>

		<form onsubmit={handleSubmit} class="space-y-4">
			<div class="space-y-1.5">
				<Label for="folder-label">Folder Name</Label>
				<Input id="folder-label" bind:value={label} placeholder="Runbooks" required />
			</div>

			<div class="space-y-1.5">
				<Label for="folder-path">Folder Path</Label>
				<div class="flex items-center">
					<span
						class="flex h-9 items-center rounded-l-md border border-r-0 border-input bg-muted px-2.5 font-mono text-xs text-muted-foreground"
					>
						/
					</span>
					<Input
						id="folder-path"
						bind:value={folderPath}
						oninput={() => (pathManual = true)}
						placeholder="engineering/runbooks"
						class="rounded-l-none font-mono text-sm"
						required
					/>
				</div>
			</div>

			<div class="space-y-1.5">
				<Label for="folder-icon">Icon (optional)</Label>
				<div class="flex items-center gap-2">
					<Input
						id="folder-icon"
						bind:value={icon}
						placeholder="📁"
						class="h-8 w-14 text-center text-sm"
					/>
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

			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={isSubmitting}>
					{isSubmitting ? 'Creating...' : 'Create Folder'}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
