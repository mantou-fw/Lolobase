import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { getDb as getBootstrappedDb } from '../db/bootstrap.js';
import { withTx, type Database, type DbTransaction } from '../db/client.js';
import type { EventActorKind, EventRow } from '../db/schema.js';
import { events, workspaces } from '../db/schema.js';
import { DEFAULT_ORGANIZATION_ID } from '../repositories/organization.repo.js';
import { isValidUuid } from '../db/record-id.js';
import { getTenantContext } from '../db/tenant-context.js';

export interface RecordEventInput {
	organizationId?: string;
	/** Workspace slug (preferred for existing services). */
	workspaceSlug?: string;
	/** Workspace UUID when already known. */
	workspaceId?: string;
	type: string;
	actorKind?: EventActorKind;
	actorId?: string | null;
	path?: string;
	meta?: Record<string, unknown>;
	createdAt?: Date;
}

export interface EventEntry {
	id: string;
	organizationId: string;
	workspaceId: string | null;
	type: string;
	actorKind: EventActorKind;
	actorId: string | null;
	path: string;
	meta: Record<string, unknown>;
	createdAt: string;
}

const ALLOWED_ACTOR_KINDS = new Set<EventActorKind>(['human', 'ai_agent', 'bot', 'system']);
import { runWithTenantContext } from '../db/tenant-context.js';

const IPV4_RE = /^\s*(?:\d{1,3}\.){3}\d{1,3}\s*$/;
const IPV6ISH_RE = /^\[?[0-9a-fA-F:.]{2,45}\]?$/;
/** Key names compared after removing separators, so ip/ip-address/client_ip all match. */
const IP_VALUE_KEYS = new Set([
	'ip',
	'ipaddress',
	'clientip',
	'remoteaddress',
	'xforwardedfor',
	'forwardedfor',
	'forwarded'
]);

function isRawIpKey(key: string): boolean {
	const lower = key.toLowerCase();
	const normalized = lower.replace(/[\s._-]/g, '');
	return (
		IP_VALUE_KEYS.has(normalized) ||
		lower.includes('rawip') ||
		lower.includes('raw_ip') ||
		lower.includes('forwarded')
	);
}

function isRawIpValue(value: string): boolean {
	const trimmed = value.trim().replace(/^\[|\]$/g, '');
	if (IPV4_RE.test(value)) return true;
	// Require at least two colons (or a compressed `::`) so clock times such as
	// "12:30:45" are not mistaken for addresses while IPv4-mapped IPv6 is caught.
	return (
		trimmed.includes(':') &&
		IPV6ISH_RE.test(trimmed) &&
		(trimmed.split(':').length >= 3 || trimmed.includes('::'))
	);
}

function sanitizeMetaValue(value: unknown, depth = 0): unknown {
	if (depth > 8) return undefined;
	if (typeof value === 'string') return isRawIpValue(value) ? undefined : value;
	if (Array.isArray(value)) {
		return value
			.map((entry) => sanitizeMetaValue(entry, depth + 1))
			.filter((entry) => entry !== undefined);
	}
	if (value && typeof value === 'object') {
		const clean: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
			if (isRawIpKey(key)) continue;
			const sanitized = sanitizeMetaValue(entry, depth + 1);
			if (sanitized !== undefined) clean[key] = sanitized;
		}
		return clean;
	}
	return value;
}

function sanitizeMeta(meta: unknown): Record<string, unknown> {
	if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
	const sanitized = sanitizeMetaValue(meta, 0);
	return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
		? (sanitized as Record<string, unknown>)
		: {};
}

function toEntry(row: EventRow): EventEntry {
	return {
		id: row.id,
		organizationId: row.organizationId,
		workspaceId: row.workspaceId,
		type: row.type,
		actorKind: row.actorKind,
		actorId: row.actorId,
		path: row.path,
		meta:
			row.meta && typeof row.meta === 'object' && !Array.isArray(row.meta) ? row.meta : {},
		createdAt: row.createdAt.toISOString()
	};
}

async function resolveEventScope(
	executor: Database | DbTransaction,
	input: RecordEventInput
): Promise<{ organizationId: string; workspaceId: string | null }> {
	let workspaceId = input.workspaceId && isValidUuid(input.workspaceId) ? input.workspaceId : null;
	let organizationId =
		input.organizationId && isValidUuid(input.organizationId)
			? input.organizationId
			: getTenantContext()?.orgId ?? null;

	if (workspaceId) {
		const [workspace] = await executor
			.select({ organizationId: workspaces.organizationId })
			.from(workspaces)
			.where(eq(workspaces.id, workspaceId))
			.limit(1);
		if (workspace) {
			organizationId ??= workspace.organizationId;
		} else {
			workspaceId = null;
		}
	}
	if (!workspaceId && input.workspaceSlug) {
		const [workspace] = await executor
			.select({ id: workspaces.id, organizationId: workspaces.organizationId })
			.from(workspaces)
			.where(
				organizationId
					? and(eq(workspaces.organizationId, organizationId), eq(workspaces.slug, input.workspaceSlug))
					: eq(workspaces.slug, input.workspaceSlug)
			)
			.limit(1);
		if (workspace) {
			workspaceId = workspace.id;
			organizationId ??= workspace.organizationId;
		}
	}
	if (!organizationId) organizationId = DEFAULT_ORGANIZATION_ID;
	if (workspaceId && !isValidUuid(workspaceId)) workspaceId = null;
	return { organizationId, workspaceId };
}

/** Append an event to the unified tenant-scoped events table. */
export async function recordEvent(input: RecordEventInput): Promise<EventEntry> {
	const type = input.type.trim();
	if (!type || type.length > 120) throw new Error('Invalid event type');
	const actorKind: EventActorKind = ALLOWED_ACTOR_KINDS.has(input.actorKind ?? 'system')
		? (input.actorKind ?? 'system')
		: 'system';
	const meta = sanitizeMeta(input.meta);
	const createdAt = input.createdAt ?? new Date();

	const run = async (tx: Database | DbTransaction) => {
		const scope = await resolveEventScope(tx, input);
		const [created] = await tx
			.insert(events)
			.values({
				organizationId: scope.organizationId,
				workspaceId: scope.workspaceId,
				type,
				actorKind,
				actorId: input.actorId ?? null,
				path: (input.path ?? '').trim().slice(0, 500),
				meta,
				createdAt
			})
			.returning();
		if (!created) throw new Error('Failed to record event');
		return toEntry(created);
	};

	const orgId =
		input.organizationId && isValidUuid(input.organizationId)
			? input.organizationId
			: getTenantContext()?.orgId ?? DEFAULT_ORGANIZATION_ID;
	return runWithTenantContext(
		{
			orgId,
			source: getTenantContext()?.source ?? 'default',
			...(getTenantContext()?.workspaceId ? { workspaceId: getTenantContext()!.workspaceId } : {})
		},
		() => withTx(run)
	);
}

export async function listEvents(options: {
	organizationId?: string;
	workspaceSlug?: string;
	workspaceId?: string;
	type?: string;
	actorKind?: EventActorKind;
	limit?: number;
	since?: Date;
	until?: Date;
} = {}): Promise<EventEntry[]> {
	const orgId =
		options.organizationId && isValidUuid(options.organizationId)
			? options.organizationId
			: getTenantContext()?.orgId ?? DEFAULT_ORGANIZATION_ID;
	return runWithTenantContext(
		{ orgId, source: getTenantContext()?.source ?? 'default' },
		() =>
			withTx(async (tx) => {
				const db = tx as unknown as Database;
				const conditions = [];
				if (options.organizationId && isValidUuid(options.organizationId)) {
					conditions.push(eq(events.organizationId, options.organizationId));
				}
				if (options.workspaceId && isValidUuid(options.workspaceId)) {
					conditions.push(eq(events.workspaceId, options.workspaceId));
				} else if (options.workspaceSlug) {
					const [workspace] = await db
						.select({ id: workspaces.id })
						.from(workspaces)
						.where(eq(workspaces.slug, options.workspaceSlug))
						.limit(1);
					if (!workspace) return [];
					conditions.push(eq(events.workspaceId, workspace.id));
				}
				if (options.type) conditions.push(eq(events.type, options.type));
				if (options.actorKind) conditions.push(eq(events.actorKind, options.actorKind));
				if (options.since) conditions.push(gte(events.createdAt, options.since));
				if (options.until) conditions.push(lte(events.createdAt, options.until));
				const limit = Math.min(Math.max(Math.floor(options.limit ?? 100), 1), 500);
				const rows = await db
					.select()
					.from(events)
					.where(conditions.length > 0 ? and(...conditions) : sql`true`)
					.orderBy(desc(events.createdAt))
					.limit(limit);
				return rows.map(toEntry);
			})
	);
}

export async function countEventsByType(workspaceSlug: string): Promise<Map<string, number>> {
	const db = await getBootstrappedDb();
	const [workspace] = await db
		.select({ id: workspaces.id })
		.from(workspaces)
		.where(eq(workspaces.slug, workspaceSlug))
		.limit(1);
	if (!workspace) return new Map();
	const rows = await db
		.select({ type: events.type, count: sql<number>`count(*)::int` })
		.from(events)
		.where(eq(events.workspaceId, workspace.id))
		.groupBy(events.type);
	return new Map(rows.map((row) => [row.type, Number(row.count) || 0]));
}
