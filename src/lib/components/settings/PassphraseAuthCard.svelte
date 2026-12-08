<script lang="ts">
	import { Lock, LogOut, ShieldCheck } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import type { AuthStatus } from '#lib/domain/settings/settings.types.js';
	import { signInPassphraseForm, signOutCommand } from '#lib/remote/settings.remote.js';

	interface Props {
		auth: AuthStatus;
	}

	let { auth }: Props = $props();
	let isSigningOut = $state(false);

	async function handleSignOut() {
		isSigningOut = true;
		try {
			await signOutCommand();
			toast.success('Signed out of local editing session');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to sign out');
		} finally {
			isSigningOut = false;
		}
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title class="flex items-center gap-2 text-base">
			{#if auth.isAuthenticated}
				<ShieldCheck class="size-4 text-emerald-500" />
			{:else}
				<Lock class="size-4 text-amber-500" />
			{/if}
			Local Access Control
		</Card.Title>
		<Card.Description>
			Configured via server-only <code class="font-mono text-xs">WIKI_ADMIN_PASSPHRASE</code> environment variable
		</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if !auth.passphraseEnabled}
			<p class="text-sm text-muted-foreground">
				Frictionless single-user local mode is active. To require a passphrase for edits, set
				<code class="rounded bg-muted px-1 py-0.5 font-mono text-xs">WIKI_ADMIN_PASSPHRASE</code>
				in your local <code class="font-mono text-xs">.env</code> file (never exposed to the client).
			</p>
		{:else if auth.isAuthenticated}
			<div class="flex flex-wrap items-center justify-between gap-3">
				<p class="text-sm text-muted-foreground">
					Your HttpOnly signed session is unlocked for creating, editing, and managing pages.
				</p>
				<Button variant="outline" size="sm" onclick={handleSignOut} disabled={isSigningOut} class="gap-1.5">
					<LogOut class="size-4" />
					Lock Session
				</Button>
			</div>
		{:else}
			<form
				{...signInPassphraseForm.enhance(async ({ submit }) => {
					try {
						await submit();
						toast.success('Editing session unlocked');
					} catch {
						toast.error('Incorrect passphrase');
					}
				})}
				class="flex flex-col gap-3 sm:flex-row sm:items-end"
			>
				<div class="flex-1 space-y-1.5">
					<Label for="unlock-passphrase">Edit Passphrase</Label>
					<Input
						id="unlock-passphrase"
						name="passphrase"
						type="password"
						placeholder="Enter local passphrase"
						required
					/>
				</div>
				<Button type="submit" size="sm" disabled={Boolean(signInPassphraseForm.pending)}>
					Unlock Editing
				</Button>
			</form>
		{/if}
	</Card.Content>
</Card.Root>
