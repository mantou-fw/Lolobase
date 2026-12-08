<script lang="ts">
	import { Plus, Save, ShieldAlert, Trash2 } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import {
		PAGE_RULE_PERMISSIONS,
		PERMISSION_GROUPS,
		type PageAccessRule,
		type PageRuleEffect,
		type PageRuleMatch,
		type PageRulePermission,
		type Permission,
		type RbacRoleWithUsage
	} from '#lib/domain/rbac/rbac.types.js';
	import { deleteRbacRoleCommand, updateRbacRoleCommand } from '#lib/remote/rbac.remote.js';

	interface Props {
		role: RbacRoleWithUsage;
		onDeleted?: () => void;
	}

	let { role, onDeleted }: Props = $props();

	let name = $state('');
	let description = $state('');
	let permissions = $state<Permission[]>([]);
	let pageRules = $state<PageAccessRule[]>([]);
	let isBusy = $state(false);

	// New page-rule draft fields
	let ruleEffect = $state<PageRuleEffect>('deny');
	let ruleMatch = $state<PageRuleMatch>('subtree');
	let rulePath = $state('');
	let rulePerms = $state<PageRulePermission[]>(['pages:write']);

	let isSuperAdmin = $derived(role.slug === 'admin');

	$effect(() => {
		name = role.name;
		description = role.description;
		permissions = [...role.permissions];
		pageRules = role.pageRules.map((r) => ({ ...r, permissions: [...r.permissions] }));
	});

	function togglePermission(perm: Permission) {
		if (isSuperAdmin) return;
		if (permissions.includes(perm)) {
			permissions = permissions.filter((p) => p !== perm);
		} else {
			permissions = [...permissions, perm];
		}
	}

	function toggleRulePerm(perm: PageRulePermission) {
		if (rulePerms.includes(perm)) {
			if (rulePerms.length === 1) return;
			rulePerms = rulePerms.filter((p) => p !== perm);
		} else {
			rulePerms = [...rulePerms, perm];
		}
	}

	function addPageRule() {
		const cleaned = rulePath.trim();
		if (!cleaned) {
			toast.error('Enter a path (e.g. architecture or guides/start)');
			return;
		}
		pageRules = [
			...pageRules,
			{
				effect: ruleEffect,
				match: ruleMatch,
				path: cleaned,
				permissions: [...rulePerms]
			}
		];
		rulePath = '';
	}

	function removePageRule(index: number) {
		pageRules = pageRules.filter((_, idx) => idx !== index);
	}

	async function handleSave(event: SubmitEvent) {
		event.preventDefault();
		isBusy = true;
		try {
			await updateRbacRoleCommand({
				slug: role.slug,
				name: name.trim(),
				description: description.trim(),
				permissions,
				pageRules
			});
			toast.success(`Saved role "${name.trim()}"`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to save role');
		} finally {
			isBusy = false;
		}
	}

	async function handleDelete() {
		isBusy = true;
		try {
			await deleteRbacRoleCommand({ slug: role.slug });
			toast.success(`Deleted role "${role.name}"`);
			onDeleted?.();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Unable to delete role');
		} finally {
			isBusy = false;
		}
	}
</script>

<Card.Root>
	<Card.Header class="border-b border-border pb-4">
		<div class="flex flex-wrap items-start justify-between gap-3">
			<div>
				<Card.Title class="flex items-center gap-2 text-lg">
					<span>{role.name}</span>
					<Badge variant="outline" class="font-mono text-xs">{role.slug}</Badge>
					{#if role.isSystem}
						<Badge variant="secondary" class="text-[10px]">System</Badge>
					{/if}
				</Card.Title>
				<Card.Description>
					Assigned to {role.userCount} {role.userCount === 1 ? 'user' : 'users'}
				</Card.Description>
			</div>

			<div class="flex items-center gap-2">
				{#if !role.isSystem}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						class="gap-1.5 text-destructive hover:text-destructive"
						disabled={isBusy}
						onclick={handleDelete}
					>
						<Trash2 class="size-3.5" />
						Delete Role
					</Button>
				{/if}
				<Button type="submit" form={`role-form-${role.slug}`} size="sm" class="gap-1.5" disabled={isBusy}>
					<Save class="size-3.5" />
					{isBusy ? 'Saving...' : 'Save Role'}
				</Button>
			</div>
		</div>
	</Card.Header>

	<Card.Content class="space-y-6 pt-5">
		<form id={`role-form-${role.slug}`} onsubmit={handleSave} class="space-y-6">
			<div class="grid gap-4 sm:grid-cols-2">
				<div class="space-y-1.5">
					<Label for={`rname-${role.slug}`}>Display Name</Label>
					<Input id={`rname-${role.slug}`} bind:value={name} required />
				</div>
				<div class="space-y-1.5">
					<Label for={`rdesc-${role.slug}`}>Description</Label>
					<Input id={`rdesc-${role.slug}`} bind:value={description} />
				</div>
			</div>

			{#if isSuperAdmin}
				<div class="flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
					<ShieldAlert class="size-4 shrink-0 text-primary" />
					<span>The built-in Administrator role always holds all permissions to prevent lockouts.</span>
				</div>
			{/if}

			<!-- Permission Matrix -->
			<div class="space-y-4">
				<h3 class="text-sm font-semibold">Global Permissions</h3>
				<div class="grid gap-4 md:grid-cols-3">
					{#each PERMISSION_GROUPS as group (group.group)}
						<div class="space-y-2.5 rounded-lg border border-border p-3.5">
							<p class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
								{group.group}
							</p>
							<div class="space-y-2">
								{#each group.items as item (item.permission)}
									<label class="flex cursor-pointer items-start gap-2.5 text-xs">
										<input
											type="checkbox"
											checked={isSuperAdmin || permissions.includes(item.permission)}
											disabled={isSuperAdmin}
											onchange={() => togglePermission(item.permission)}
											class="mt-0.5 size-3.5 shrink-0 rounded border-input accent-primary"
										/>
										<span class="space-y-0.5">
											<span class="block font-medium text-foreground">{item.label}</span>
											<span class="block text-[11px] text-muted-foreground">{item.description}</span>
										</span>
									</label>
								{/each}
							</div>
						</div>
					{/each}
				</div>
			</div>

			<!-- Path-Scoped Page Access Rules -->
			{#if !isSuperAdmin}
				<div class="space-y-3 border-t border-border pt-5">
					<div>
						<h3 class="text-sm font-semibold">Path Access Rules</h3>
						<p class="text-xs text-muted-foreground">
							Override global page permissions for specific paths. More specific paths win; Deny overrides Allow at equal specificity.
						</p>
					</div>

					<div class="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-muted/30 p-3">
						<div class="space-y-1">
							<Label class="text-[11px]">Effect</Label>
							<select
								bind:value={ruleEffect}
								class="h-8 rounded-md border border-input bg-background px-2 text-xs"
							>
								<option value="deny">Deny</option>
								<option value="allow">Allow</option>
							</select>
						</div>

						<div class="space-y-1">
							<Label class="text-[11px]">Match</Label>
							<select
								bind:value={ruleMatch}
								class="h-8 rounded-md border border-input bg-background px-2 text-xs"
							>
								<option value="subtree">Subtree</option>
								<option value="exact">Exact</option>
								<option value="prefix">Prefix</option>
							</select>
						</div>

						<div class="min-w-40 flex-1 space-y-1">
							<Label class="text-[11px]">Path</Label>
							<Input
								bind:value={rulePath}
								placeholder="architecture or guides/start"
								class="h-8 font-mono text-xs"
							/>
						</div>

						<div class="space-y-1">
							<Label class="text-[11px]">Permissions</Label>
							<div class="flex flex-wrap gap-1">
								{#each PAGE_RULE_PERMISSIONS as perm (perm)}
									<Button
										type="button"
										variant={rulePerms.includes(perm) ? 'secondary' : 'outline'}
										size="sm"
										class="h-8 px-2 font-mono text-[10px]"
										onclick={() => toggleRulePerm(perm)}
									>
										{perm.replace('pages:', '')}
									</Button>
								{/each}
							</div>
						</div>

						<Button type="button" variant="outline" size="sm" class="h-8 gap-1 text-xs" onclick={addPageRule}>
							<Plus class="size-3.5" />
							Add Rule
						</Button>
					</div>

					{#if pageRules.length === 0}
						<p class="text-xs text-muted-foreground">
							No path overrides configured. Global permissions apply to all paths.
						</p>
					{:else}
						<div class="divide-y divide-border rounded-md border border-border">
							{#each pageRules as rule, idx (`${rule.effect}-${rule.match}-${rule.path}-${idx}`)}
								<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
									<div class="flex flex-wrap items-center gap-2">
										<Badge variant={rule.effect === 'deny' ? 'destructive' : 'secondary'} class="uppercase">
											{rule.effect}
										</Badge>
										<Badge variant="outline" class="capitalize">{rule.match}</Badge>
										<code class="font-mono text-foreground">/{rule.path}</code>
										<div class="flex flex-wrap gap-1">
											{#each rule.permissions as perm (perm)}
												<Badge variant="outline" class="font-mono text-[10px]">{perm}</Badge>
											{/each}
										</div>
									</div>

									<Button
										type="button"
										variant="ghost"
										size="icon"
										class="size-7 text-muted-foreground hover:text-destructive"
										onclick={() => removePageRule(idx)}
										aria-label="Remove rule"
									>
										<Trash2 class="size-3.5" />
									</Button>
								</div>
							{/each}
						</div>
					{/if}
				</div>
			{/if}
		</form>
	</Card.Content>
</Card.Root>
