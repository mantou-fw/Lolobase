import { AsyncLocalStorage } from 'node:async_hooks';

export interface TenantContext {
	orgId: string;
	workspaceId?: string;
	userId?: string;
	/** Resolution source (URL/host/session/default) for diagnostics. */
	source?: 'url' | 'host' | 'session' | 'default';
}

const tenantStorage = new AsyncLocalStorage<TenantContext>();

export function getTenantContext(): TenantContext | undefined {
	return tenantStorage.getStore();
}

export function requireTenantContext(): TenantContext {
	const context = tenantStorage.getStore();
	if (!context?.orgId) {
		throw new Error('TenantContext is required for this operation');
	}
	return context;
}

export function runWithTenantContext<T>(
	context: TenantContext,
	fn: () => Promise<T>
): Promise<T> {
	return tenantStorage.run(context, fn);
}
