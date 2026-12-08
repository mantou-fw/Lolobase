<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { slugifyTitle } from '#lib/domain/page/page-path.js';
	import { createRbacRoleCommand } from '#lib/remote/rbac.remote.js';

	interface Props {
		open: boolean;
		onCreated?: (slug: string) => void;
	}

	let { open = $bindable(false), onCreated }: Props = $props();

	let name = $state('');
	let slug = $state('');
	let slugManual = $state(false);
	let description = $state('');
	let isBusy = $state(false);

	$effect(() => {
		if (slugManual) return;
		slug = slugifyTitle(name);
	});

	function resetForm() {
		name = '';
		slug = '';
		slugManual = false;
		description = '';
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (!name.trim() || !slug.trim()) return;
		isBusy = true;
		try {
			const created = await createRbacRoleCommand({
				slug: slug.trim(),
				name: name.trim(),
				description: description.trim(),
				permissions: ['pages:read', 'comments:read', 'comments:write', 'approvals:submit'],
				pageRules: []
			});
			open = false;
			resetForm();
			toast.success(`Created role "${created.name}"`);
			onCreated?.(created.slug);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to create role');
		} finally {
			isBusy = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Create Custom Role</Dialog.Title>
			<Dialog.Description>
				Define a reusable role with granular permissions and optional path-scoped access rules.
			</Dialog.Description>
		</Dialog.Header>

		<form onsubmit={handleSubmit} class="space-y-4">
			<div class="space-y-1.5">
				<Label for="role-name">Role Name</Label>
				<Input id="role-name" bind:value={name} placeholder="Docs Contributor" required />
			</div>

			<div class="space-y-1.5">
				<Label for="role-slug">Role Slug</Label>
				<Input
					id="role-slug"
					bind:value={slug}
					oninput={() => (slugManual = true)}
					placeholder="docs-contributor"
					class="font-mono text-sm"
					required
				/>
			</div>

			<div class="space-y-1.5">
				<Label for="role-desc">Description</Label>
				<Input
					id="role-desc"
					bind:value={description}
					placeholder="Can edit guides but cannot modify architecture docs"
				/>
			</div>

			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={isBusy}>
					{isBusy ? 'Creating...' : 'Create Role'}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
