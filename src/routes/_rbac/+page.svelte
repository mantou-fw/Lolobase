<script lang="ts">
	import { Lock, Plus, Shield, Users } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AdminSettingsNav from '#lib/components/layout/AdminSettingsNav.svelte';
	import CreateRoleDialog from '#lib/components/rbac/CreateRoleDialog.svelte';
	import RoleEditorCard from '#lib/components/rbac/RoleEditorCard.svelte';
	import AsyncBoundary from '#lib/components/shared/AsyncBoundary.svelte';
	import EmptyState from '#lib/components/shared/EmptyState.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import {
		fetchAuthSession,
		fetchUsersList,
		updateUserRoleCommand
	} from '#lib/remote/auth.remote.js';
	import { fetchRbacRoles } from '#lib/remote/rbac.remote.js';

	let activeTab = $state<'roles' | 'users'>('roles');
	let selectedRoleSlug = $state('editor');
	let createRoleOpen = $state(false);
	let isBusy = $state(false);

	async function handleAssignRole(userId: string, roleSlug: string) {
		isBusy = true;
		try {
			await updateUserRoleCommand({ userId, role: roleSlug });
			await fetchRbacRoles().refresh();
			toast.success(`Assigned role "${roleSlug}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to assign role');
		} finally {
			isBusy = false;
		}
	}
</script>

<svelte:head>
	<title>RBAC & Roles · Lolobase</title>
</svelte:head>

<AsyncBoundary>
	{@const session = await fetchAuthSession()}

	{#if !session.canManageUsers}
		<EmptyState
			icon={Lock}
			title="Administrator Permission Required"
			description="Your current role does not hold the rbac:manage permission required to configure roles and user access."
		>
			{#snippet action()}
				<Button href="/" variant="outline">Back to Home</Button>
			{/snippet}
		</EmptyState>
	{:else}
		{@const roles = await fetchRbacRoles()}
		{@const users = await fetchUsersList()}
		{@const currentRole = roles.find((r) => r.slug === selectedRoleSlug) ?? roles[0]}

		<div class="space-y-6">
			<AdminSettingsNav />

			<div class="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
				<div class="space-y-1">
					<h1 class="flex items-center gap-2 text-2xl font-bold tracking-tight">
						<Shield class="size-6 shrink-0 text-muted-foreground" />
						<span>RBAC & Access Control</span>
					</h1>
					<p class="text-sm text-muted-foreground">
						Configure granular permissions, path-scoped page rules, and user role assignments
					</p>
				</div>

				<div class="flex items-center gap-2">
					<div class="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
						<Button
							type="button"
							variant={activeTab === 'roles' ? 'secondary' : 'ghost'}
							size="sm"
							class="h-7 gap-1.5 px-3 text-xs"
							onclick={() => (activeTab = 'roles')}
						>
							<Shield class="size-3.5" />
							Roles ({roles.length})
						</Button>
						<Button
							type="button"
							variant={activeTab === 'users' ? 'secondary' : 'ghost'}
							size="sm"
							class="h-7 gap-1.5 px-3 text-xs"
							onclick={() => (activeTab = 'users')}
						>
							<Users class="size-3.5" />
							Users ({users.length})
						</Button>
					</div>

					<Button size="sm" class="gap-1.5" onclick={() => (createRoleOpen = true)}>
						<Plus class="size-4" />
						New Role
					</Button>
				</div>
			</div>

			{#if activeTab === 'roles'}
				<div class="grid gap-6 lg:grid-cols-[260px_1fr]">
					<div class="space-y-1.5">
						{#each roles as role (role.id)}
							<button
								type="button"
								onclick={() => (selectedRoleSlug = role.slug)}
								class="flex w-full items-center justify-between rounded-lg border px-3 py-2.5 text-left transition-colors {currentRole?.slug ===
								role.slug
									? 'border-primary bg-accent/60'
									: 'border-border bg-card hover:bg-muted/40'}"
							>
								<div class="min-w-0">
									<p class="truncate text-sm font-medium">{role.name}</p>
									<p class="font-mono text-[11px] text-muted-foreground">
										{role.permissions.length} perms · {role.pageRules.length} rules
									</p>
								</div>
								<Badge variant="secondary" class="shrink-0 text-[10px]">
									{role.userCount}
								</Badge>
							</button>
						{/each}
					</div>

					<div class="min-w-0">
						{#if currentRole}
							<RoleEditorCard
								role={currentRole}
								onDeleted={() => (selectedRoleSlug = 'admin')}
							/>
						{/if}
					</div>
				</div>
			{:else}
				<Card.Root>
					<Card.Header>
						<Card.Title class="text-base">Registered Users ({users.length})</Card.Title>
						<Card.Description>
							Assign any system or custom RBAC role to control each user's permissions
						</Card.Description>
					</Card.Header>
					<Card.Content>
						<div class="divide-y divide-border rounded-md border border-border">
							{#each users as item (item.id)}
								<div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
									<div class="flex items-center gap-3">
										<div
											class="flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
											style:background-color={item.avatarColor}
										>
											{item.name.slice(0, 2).toUpperCase()}
										</div>
										<div>
											<p class="font-medium leading-tight">
												{item.name}
												{#if item.id === session.user?.id}
													<Badge variant="outline" class="ml-1.5 text-[10px]">You</Badge>
												{/if}
											</p>
											<p class="text-xs text-muted-foreground">{item.email}</p>
										</div>
									</div>

									<select
										value={item.role}
										disabled={isBusy || item.id === session.user?.id}
										onchange={(e) => handleAssignRole(item.id, e.currentTarget.value)}
										class="h-8 rounded-md border border-input bg-background px-2.5 text-xs font-medium disabled:opacity-60"
										aria-label={`Role for ${item.name}`}
									>
										{#each roles as r (r.slug)}
											<option value={r.slug}>{r.name} ({r.slug})</option>
										{/each}
									</select>
								</div>
							{/each}
						</div>
					</Card.Content>
				</Card.Root>
			{/if}
		</div>

		<CreateRoleDialog
			bind:open={createRoleOpen}
			onCreated={(slug) => (selectedRoleSlug = slug)}
		/>
	{/if}
</AsyncBoundary>
