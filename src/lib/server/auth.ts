import { createHash } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { organization } from 'better-auth/plugins';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { getRequestEvent } from '$app/server';
import { authDb } from './db/client.js';
import {
	accounts,
	authSessions,
	invitations,
	organizationMembers,
	organizations,
	users,
	verifications
} from './db/schema.js';
import { getServerConfig } from './config/env.js';
import { provisionUserForDefaultOrganization } from './repositories/organization.repo.js';
import { hashNativePassword, verifyNativePassword } from './security/password.js';

interface BetterAuthSingleton {
	instance: ReturnType<typeof createBetterAuth> | null;
}

const GLOBAL_AUTH_KEY = '__lolobaseBetterAuth' as const;

function getSingletonState(): BetterAuthSingleton {
	const store = globalThis as Record<string, unknown>;
	if (!store[GLOBAL_AUTH_KEY]) {
		store[GLOBAL_AUTH_KEY] = { instance: null } satisfies BetterAuthSingleton;
	}
	return store[GLOBAL_AUTH_KEY] as BetterAuthSingleton;
}

function resolveMembershipLimit(): number {
	const raw = process.env.BETTER_AUTH_MEMBERSHIP_LIMIT?.trim();
	if (raw) {
		const parsed = Number.parseInt(raw, 10);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	return 1000;
}

function resolveBaseUrl(): string {
	const config = getServerConfig();
	const candidate =
		process.env.BETTER_AUTH_URL?.trim() ||
		config.publicSiteUrl?.trim() ||
		'http://localhost:3000';
	try {
		const parsed = new URL(candidate);
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			return parsed.origin;
		}
	} catch {
		// Fall back to local default below.
	}
	return 'http://localhost:3000';
}

function deriveAuthSecret(): string {
	const config = getServerConfig();
	const raw = process.env.BETTER_AUTH_SECRET?.trim() || config.sessionSecret || 'lolobase-dev';
	// Better Auth requires >= 32 characters; derive a stable 64-hex-char secret.
	return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function resolveTrustedOrigins(baseUrl: string): string[] {
	const origins = new Set<string>([baseUrl, 'http://localhost:3000', 'http://127.0.0.1:3000']);
	const configured = process.env.BETTER_AUTH_TRUSTED_ORIGINS?.trim();
	if (configured) {
		for (const entry of configured.split(',')) {
			try {
				const parsed = new URL(entry.trim());
				if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
					origins.add(parsed.origin);
				}
			} catch {
				// Ignore invalid entries.
			}
		}
	}
	return [...origins];
}

function createBetterAuth() {
	const baseUrl = resolveBaseUrl();
	const secret = deriveAuthSecret();
	return betterAuth({
		appName: 'Lolobase',
		baseURL: baseUrl,
		basePath: '/_api/auth',
		secret,
		trustedOrigins: resolveTrustedOrigins(baseUrl),
		database: drizzleAdapter(authDb, {
			provider: 'pg',
			schema: {
				user: users,
				session: authSessions,
				account: accounts,
				verification: verifications,
				organization: organizations,
				member: organizationMembers,
				invitation: invitations
			}
		}),
		emailAndPassword: {
			enabled: true,
			minPasswordLength: 8,
			maxPasswordLength: 128,
			// Preserve Lolobase's scrypt$<salt>$<hash> format for legacy users/accounts.
			password: {
				hash: async (password: string) => hashNativePassword(password),
				verify: async ({ hash, password }: { hash: string; password: string }) =>
					verifyNativePassword(password, hash)
			}
		},
		advanced: {
			database: {
				generateId: 'uuid'
			}
		},
		databaseHooks: {
			user: {
				create: {
					after: async (user: { id: string; email?: string }) => {
						await provisionUserForDefaultOrganization({
							userId: user.id,
							email: user.email
						});
					}
				}
			}
		},
		plugins: [
			organization({
				requireEmailVerificationOnInvitation: true,
				membershipLimit: resolveMembershipLimit(),
				allowUserToCreateOrganization: true,
				organizationHooks: {
					afterCreateOrganization: async ({ organization, user }) => {
						try {
							const mod = await import('./repositories/organization.repo.js');
							await mod.provisionWorkspaceForOrganization({
								organizationId: organization.id,
								organizationName: organization.name,
								userId: user.id
							});
						} catch (error) {
							console.error(
								'[auth] organization workspace provisioning failed:',
								error instanceof Error ? error.message : 'unknown error'
							);
						}
					}
				}
			}),
			sveltekitCookies(() => {
				try {
					return getRequestEvent();
				} catch {
					// Programmatic/test calls outside a SvelteKit request context.
					return undefined as unknown as ReturnType<typeof getRequestEvent>;
				}
			})
		]
	});
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

/** Lazy Better Auth singleton (uses the dynamic db proxy so test pool resets work). */
export function getBetterAuth(): BetterAuthInstance {
	const state = getSingletonState();
	if (!state.instance) {
		state.instance = createBetterAuth();
	}
	return state.instance;
}

/** Test helper: drop cached auth instance so config/env changes take effect. */
export function resetBetterAuthForTests(): void {
	getSingletonState().instance = null;
}
