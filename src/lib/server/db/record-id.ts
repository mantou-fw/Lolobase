import { randomUUID } from 'node:crypto';

/**
 * Canonical identifier format for the PostgreSQL data layer.
 * Phase 1 standardizes every generated surrogate key on UUID v4.
 */
export function generateId(): string {
	return randomUUID();
}

/** Short alias for call sites that prefer `newId()` over `generateId()`. */
export function newId(): string {
	return generateId();
}

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Returns true only for a well-formed RFC 4122 UUID v4 string. */
export function isValidUuid(value: unknown): value is string {
	return typeof value === 'string' && UUID_V4_PATTERN.test(value);
}

export function assertValidUuid(value: unknown, label = 'id'): string {
	if (!isValidUuid(value)) {
		throw new Error(`${label} must be a valid UUID v4`);
	}
	return value;
}

/**
 * Detects legacy SurrealDB record IDs such as `page:abc123` or `page:⟨abc123⟩`
 * without parsing or decomposing them. Used only for diagnostics/migration
 * guards; the PostgreSQL layer never derives IDs from `table:key` strings.
 */
const LEGACY_SURREAL_RECORD_ID_PATTERN =
	/^[A-Za-z_][A-Za-z0-9_]*:(?:⟨[^⟩]+⟩|`[^`]+`|[^\s]+)$/;

export function isLegacySurrealRecordId(value: unknown): value is string {
	return typeof value === 'string' && LEGACY_SURREAL_RECORD_ID_PATTERN.test(value);
}
