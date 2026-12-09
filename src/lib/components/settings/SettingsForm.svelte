<script lang="ts">
	import { Save } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import type { WorkspaceSettings } from '#lib/domain/settings/settings.types.js';
	import { updateSettingsForm } from '#lib/remote/settings.remote.js';

	interface Props {
		settings: WorkspaceSettings;
	}

	let { settings }: Props = $props();

	let siteTitle = $state('');
	let siteDescription = $state('');
	let homePath = $state('home');
	let showDraftsInSidebar = $state(true);
	let requireApprovalForEdits = $state(false);

	$effect(() => {
		siteTitle = settings.siteTitle;
		siteDescription = settings.siteDescription;
		homePath = settings.homePath;
		showDraftsInSidebar = settings.showDraftsInSidebar;
		requireApprovalForEdits = settings.requireApprovalForEdits;
	});
</script>

<Card.Root>
	<Card.Header>
		<Card.Title class="text-base">General Workspace Settings</Card.Title>
		<Card.Description>
			Persisted in your embedded SurrealDB instance using SvelteKit remote forms
		</Card.Description>
	</Card.Header>
	<Card.Content>
		<form
			{...updateSettingsForm.enhance(async ({ submit }) => {
				try {
					await submit();
					toast.success('Workspace settings saved');
				} catch (err) {
					toast.error(err instanceof Error ? err.message : 'Unable to save settings');
				}
			})}
			class="space-y-4"
		>
			<div class="space-y-1.5">
				<Label for="settings-site-title">Workspace Title</Label>
				<Input
					id="settings-site-title"
					name="siteTitle"
					bind:value={siteTitle}
					required
				/>
			</div>

			<div class="space-y-1.5">
				<Label for="settings-site-desc">Description</Label>
				<Input
					id="settings-site-desc"
					name="siteDescription"
					bind:value={siteDescription}
				/>
			</div>

			<div class="space-y-1.5">
				<Label for="settings-home-path">Home Page Path</Label>
				<Input
					id="settings-home-path"
					name="homePath"
					bind:value={homePath}
					class="font-mono text-sm"
					required
				/>
			</div>

			<label class="flex items-center gap-2.5 text-sm">
				<input
					type="checkbox"
					name="showDraftsInSidebar"
					bind:checked={showDraftsInSidebar}
					class="size-4 rounded border-input accent-primary"
				/>
				<span>Show draft pages in sidebar navigation</span>
			</label>

			<label class="flex items-center gap-2.5 text-sm">
				<input
					type="checkbox"
					name="requireApprovalForEdits"
					bind:checked={requireApprovalForEdits}
					class="size-4 rounded border-input accent-primary"
				/>
				<span>Require admin approval before publishing page edits</span>
			</label>

			<Button type="submit" size="sm" class="gap-1.5" disabled={Boolean(updateSettingsForm.pending)}>
				<Save class="size-4" />
				{updateSettingsForm.pending ? 'Saving...' : 'Save Settings'}
			</Button>
		</form>
	</Card.Content>
</Card.Root>
