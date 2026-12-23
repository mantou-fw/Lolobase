import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	closeTestDatabase,
	hasTestDatabaseUrl,
	loadTestEnv,
	resetTestDatabase
} from './test-helpers.js';
import { getPool, withTx } from './client.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import { insertWorkspace } from '../repositories/workspace.repo.js';
import {
	getTenantContext,
	requireTenantContext,
	runWithTenantContext
} from './tenant-context.js';
import {
	organizationSlugFromHostname,
	resolveTenantContext
} from '../repositories/tenant-resolver.js';

loadTestEnv();

describe.skipIf(!hasTestDatabaseUrl())('TenantContext & organization resolution', () => {
	beforeAll(async () => {
		await resetTestDatabase();
	});

	afterAll(async () => {
		await closeTestDatabase();
	});

	it('extracts organization slugs from hostnames safely', () => {
		expect(organizationSlugFromHostname('acme.docs.example.com')).toBe('acme');
		expect(organizationSlugFromHostname('www.docs.example.com')).toBeNull();
		expect(organizationSlugFromHostname('localhost')).toBeNull();
		expect(organizationSlugFromHostname('127.0.0.1')).toBeNull();
		expect(organizationSlugFromHostname('docs.example.com')).toBeNull();
		expect(organizationSlugFromHostname('org-a.localhost')).toBe('org-a');
		expect(organizationSlugFromHostname('example.com')).toBeNull();
	});

	it('resolves default org, host org, and allows same workspace slug per organization', async () => {
		const inserted = await getPool().query<{ id: string }>(
			`INSERT INTO organizations (name, slug) VALUES ('Acme', 'acme') RETURNING id`
		);
		const acmeOrgId = inserted.rows[0]!.id;
		await runWithTenantContext({ orgId: acmeOrgId, source: 'host' }, () =>
			withTx(async () => {
				await insertWorkspace({
					organizationId: acmeOrgId,
					slug: 'default',
					name: 'Acme Default',
					description: '',
					icon: '📚',
					homePath: 'home',
					showDraftsInSidebar: true,
					isDefault: true,
					now: new Date().toISOString()
				});
			})
		);

		const byHost = await resolveTenantContext({
			hostname: 'acme.docs.example.com',
			workspaceSlug: 'default'
		});
		expect(byHost.orgId).toBe(acmeOrgId);
		expect(byHost.orgSlug).toBe('acme');
		expect(byHost.source).toBe('host');
		expect(byHost.workspaceId).toBeTruthy();

		const defaultOrgWorkspace = await getPool().query<{ id: string }>(
			`SELECT id FROM workspaces WHERE organization_id = $1 AND slug = 'default'`,
			[DEFAULT_ORGANIZATION_ID]
		);
		expect(byHost.workspaceId).not.toBe(defaultOrgWorkspace.rows[0]?.id);

		const byDefault = await resolveTenantContext({
			hostname: 'docs.example.com',
			workspaceSlug: 'default'
		});
		expect(byDefault.orgId).toBe(DEFAULT_ORGANIZATION_ID);
		expect(byDefault.workspaceId).toBe(defaultOrgWorkspace.rows[0]?.id);

		const bySlug = await resolveTenantContext({ orgSlug: 'acme' });
		expect(bySlug.orgId).toBe(acmeOrgId);
		expect(bySlug.source).toBe('url');
	});

	it('propagates TenantContext through AsyncLocalStorage and requires orgId', async () => {
		expect(getTenantContext()).toBeUndefined();
		expect(() => requireTenantContext()).toThrow(/TenantContext/);

		const result = await runWithTenantContext(
			{ orgId: DEFAULT_ORGANIZATION_ID, source: 'session' },
			async () => {
				expect(requireTenantContext().orgId).toBe(DEFAULT_ORGANIZATION_ID);
				return withTx(async (tx) => {
					const row = await tx.execute(
						`SELECT current_setting('app.org_id', true) AS org`
					);
					return (row.rows as unknown as Array<{ org: string }>)[0]?.org;
				});
			}
		);
		expect(result).toBe(DEFAULT_ORGANIZATION_ID);
		expect(getTenantContext()).toBeUndefined();
	});
});
