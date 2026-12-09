<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { KeyRound, LogIn, LogOut, Shield, ShieldCheck, UserPlus } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { hasPermission } from '#lib/domain/rbac/rbac.policy.js';
	import {
		fetchAuthSession,
		signInCommand,
		signOutUserCommand,
		signUpCommand
	} from '#lib/remote/auth.remote.js';

	let mode = $state<'signin' | 'signup'>('signup');
	let modeInitialized = $state(false);
	let name = $state('');
	let email = $state('');
	let password = $state('');
	let isBusy = $state(false);

	let redirectTarget = $derived.by(() => {
		const raw = page.url.searchParams.get('redirect') ?? '/';
		if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/_auth')) {
			return '/';
		}
		return raw;
	});

	$effect(() => {
		if (modeInitialized) return;
		const paramMode = page.url.searchParams.get('mode');
		mode = paramMode === 'signin' ? 'signin' : 'signup';
		modeInitialized = true;
	});

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		isBusy = true;
		try {
			if (mode === 'signup') {
				const user = await signUpCommand({
					name: name.trim(),
					email: email.trim(),
					password
				});
				toast.success(`Welcome, ${user.name} (${user.role})`);
			} else {
				const user = await signInCommand({
					email: email.trim(),
					password
				});
				toast.success(`Signed in as ${user.name}`);
			}
			password = '';
			await invalidateAll();
			await goto(redirectTarget);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Authentication failed');
		} finally {
			isBusy = false;
		}
	}

	async function handleSignOut() {
		isBusy = true;
		try {
			await signOutUserCommand();
			await invalidateAll();
			toast.success('Signed out');
			await goto('/_auth?mode=signup');
		} finally {
			isBusy = false;
		}
	}
</script>

<svelte:head>
	<title>{mode === 'signup' ? 'Sign Up' : 'Sign In'} · Lolobase</title>
</svelte:head>

<div class="mx-auto max-w-2xl space-y-6">
	<AsyncBoundary>
		{@const session = await fetchAuthSession()}

		{#if session.user}
			<div class="space-y-1">
				<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
					<ShieldCheck class="size-6 shrink-0 text-muted-foreground" />
					<span>Account & Access</span>
				</h1>
				<p class="text-sm text-muted-foreground">
					Authenticated via SurrealDB native <code class="font-mono text-xs">DEFINE ACCESS account</code>
				</p>
			</div>

			<Card.Root>
				<Card.Header>
					<div class="flex flex-wrap items-center justify-between gap-3">
						<div class="flex items-center gap-3">
							<div
								class="flex size-11 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white"
								style:background-color={session.user.avatarColor}
							>
								{session.user.name.slice(0, 2).toUpperCase()}
							</div>
							<div>
								<Card.Title class="flex items-center gap-2 text-base">
									<span>{session.user.name}</span>
									<Badge variant="secondary" class="capitalize">
										{session.role?.name ?? session.user.role}
									</Badge>
								</Card.Title>
								<Card.Description>{session.user.email}</Card.Description>
							</div>
						</div>

						<div class="flex flex-wrap items-center gap-2">
							{#if hasPermission(session.role, 'mcp:use')}
								<Button href="/_tokens" variant="outline" size="sm" class="gap-1.5">
									<KeyRound class="size-4" />
									MCP &amp; Tokens
								</Button>
							{/if}
							{#if session.canManageUsers}
								<Button href="/_rbac" variant="outline" size="sm" class="gap-1.5">
									<Shield class="size-4" />
									Manage RBAC
								</Button>
							{/if}
							<Button
								variant="outline"
								size="sm"
								class="gap-1.5"
								onclick={handleSignOut}
								disabled={isBusy}
							>
								<LogOut class="size-4" />
								Sign Out
							</Button>
						</div>
					</div>
				</Card.Header>

				<Card.Content class="space-y-3">
					<div class="space-y-1.5">
						<p class="text-xs font-medium text-muted-foreground">
							Effective Permissions ({session.permissions.length})
						</p>
						<div class="flex flex-wrap gap-1.5">
							{#each session.permissions as perm (perm)}
								<Badge variant="outline" class="font-mono text-[11px]">{perm}</Badge>
							{/each}
						</div>
					</div>
				</Card.Content>
			</Card.Root>
		{:else}
			<Card.Root>
				<Card.Header>
					<div class="flex items-start justify-between gap-3">
						<div class="space-y-1">
							<Card.Title class="text-lg">
								{mode === 'signup' ? 'Create Your Account' : 'Sign In to Lolobase'}
							</Card.Title>
							<Card.Description>
								{#if !session.hasAnyUsers}
									Create the first local account to unlock Lolobase (automatically assigned Administrator).
								{:else if mode === 'signup'}
									Sign up to access the knowledge base, or switch to Sign In if you already have an account.
								{:else}
									Sign in with your SurrealDB account credentials.
								{/if}
							</Card.Description>
						</div>

						<div class="inline-flex shrink-0 rounded-md border border-border bg-muted/40 p-0.5">
							<Button
								type="button"
								variant={mode === 'signup' ? 'secondary' : 'ghost'}
								size="sm"
								class="h-7 px-2.5 text-xs"
								onclick={() => (mode = 'signup')}
							>
								Sign Up
							</Button>
							<Button
								type="button"
								variant={mode === 'signin' ? 'secondary' : 'ghost'}
								size="sm"
								class="h-7 px-2.5 text-xs"
								onclick={() => (mode = 'signin')}
							>
								Sign In
							</Button>
						</div>
					</div>
				</Card.Header>

				<Card.Content>
					<form onsubmit={handleSubmit} class="space-y-4">
						{#if mode === 'signup'}
							<div class="space-y-1.5">
								<Label for="auth-name">Display Name</Label>
								<Input id="auth-name" bind:value={name} placeholder="Alice Chen" required />
							</div>
						{/if}

						<div class="space-y-1.5">
							<Label for="auth-email">Email</Label>
							<Input
								id="auth-email"
								type="email"
								bind:value={email}
								placeholder="alice@local.kb"
								required
							/>
						</div>

						<div class="space-y-1.5">
							<Label for="auth-password">Password</Label>
							<Input
								id="auth-password"
								type="password"
								bind:value={password}
								placeholder="At least 6 characters"
								minlength={6}
								required
							/>
						</div>

						<Button type="submit" disabled={isBusy} class="w-full gap-1.5">
							{#if mode === 'signup'}
								<UserPlus class="size-4" />
								{isBusy ? 'Creating account...' : 'Sign Up & Enter Lolobase'}
							{:else}
								<LogIn class="size-4" />
								{isBusy ? 'Signing in...' : 'Sign In'}
							{/if}
						</Button>
					</form>
				</Card.Content>
			</Card.Root>
		{/if}
	</AsyncBoundary>
</div>
