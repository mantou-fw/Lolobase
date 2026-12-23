import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/bootstrap.js';
import { withTx } from '../db/client.js';
import { runWithTenantContext } from '../db/tenant-context.js';
import { organizations, workspaces } from '../db/schema.js';
import type { TenantContext } from '../db/tenant-context.js';
import { DEFAULT_ORGANIZATION_SLUG } from './organization.repo.js';

const RESERVED_HOST_PREFIXES = new Set(['www', 'localhost', '127', '0', 'api', 'docs']);

/** Extract a candidate organization slug from a host name (e.g. acme.docs.example). */
export function organizationSlugFromHostname(hostname: string): string | null {
	const host = hostname.trim().toLowerCase().replace(/\.$/, '');
	if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
		return null;
	}
	const labels = host.split('.').filter(Boolean);
	if (labels.length < 3) return null;
	const candidate = labels[0]!;
	if (RESERVED_HOST_PREFIXES.has(candidate)) return null;
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(candidate)) return null;
	return candidate;
}

export async function resolveOrganizationIdFromHostOrSlug(input: {
	hostname?: string | null;
	orgSlug?: string | null;
}): Promise<{ orgId: string; slug: string; source: 'url' | 'host' | 'default' }> {
	const db = await getDb();
	if (input.orgSlug?.trim()) {
		const slug = input.orgSlug.trim().toLowerCase();
		const [row] = await db
			.select({ id: organizations.id, slug: organizations.slug })
			.from(organizations)
			.where(eq(organizations.slug, slug))
			.limit(1);
		if (row) return { orgId: row.id, slug: row.slug, source: 'url' };
	}
	const hostSlug = input.hostname ? organizationSlugFromHostname(input.hostname) : null;
	if (hostSlug) {
		const [row] = await db
			.select({ id: organizations.id, slug: organizations.slug })
			.from(organizations)
			.where(eq(organizations.slug, hostSlug))
			.limit(1);
		if (row) return { orgId: row.id, slug: row.slug, source: 'host' };
	}
	const [fallback] = await db
		.select({ id: organizations.id, slug: organizations.slug })
		.from(organizations)
		.where(eq(organizations.slug, DEFAULT_ORGANIZATION_SLUG))
		.limit(1);
	if (!fallback) {
		throw new Error('Default organization is not initialized');
	}
	return { orgId: fallback.id, slug: fallback.slug, source: 'default' };
}

export async function resolveTenantContext(input: {
	hostname?: string | null;
	orgSlug?: string | null;
	workspaceSlug?: string | null;
	userId?: string | null;
}): Promise<TenantContext & { orgSlug: string }> {
	const org = await resolveOrganizationIdFromHostOrSlug({
		hostname: input.hostname,
		orgSlug: input.orgSlug
	});
	let workspaceId: string | undefined;
	const workspaceSlug = input.workspaceSlug?.trim().toLowerCase();
	if (workspaceSlug) {
		workspaceId = await runWithTenantContext(
			{ orgId: org.orgId, source: org.source },
			() =>
				withTx(async (tx) => {
					const [workspace] = await tx
						.select({ id: workspaces.id })
						.from(workspaces)
						.where(
							and(
								eq(workspaces.organizationId, org.orgId),
								eq(workspaces.slug, workspaceSlug)
							)
						)
						.limit(1);
					return workspace?.id;
				})
		);
	}
	return {
		orgId: org.orgId,
		orgSlug: org.slug,
		...(workspaceId ? { workspaceId } : {}),
		...(input.userId ? { userId: input.userId } : {}),
		source: org.source
	};
}
