import { describe, expect, it } from 'vitest';
import {
	assertValidUuid,
	generateId,
	isLegacySurrealRecordId,
	isValidUuid,
	newId
} from './record-id.js';

describe('PostgreSQL record id helpers', () => {
	it('generates canonical UUID v4 values for both aliases', () => {
		const generated = generateId();
		const aliased = newId();
		expect(generated).not.toBe(aliased);
		expect(isValidUuid(generated)).toBe(true);
		expect(isValidUuid(aliased)).toBe(true);
		expect(generated).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
		);
	});

	it('rejects legacy table:id identifiers and malformed values', () => {
		expect(isValidUuid('page:abc123')).toBe(false);
		expect(isValidUuid('123e4567-e89b-12d3-a456-426614174000')).toBe(false);
		expect(isValidUuid('')).toBe(false);
		expect(isValidUuid(null)).toBe(false);
		expect(isValidUuid(42)).toBe(false);
	});

	it('assertValidUuid throws for invalid ids and returns valid ids', () => {
		const id = generateId();
		expect(assertValidUuid(id)).toBe(id);
		expect(() => assertValidUuid('page:abc123')).toThrow(/UUID v4/);
	});

	it('detects legacy SurrealDB record ids without decomposing them', () => {
		expect(isLegacySurrealRecordId('page:abc123')).toBe(true);
		expect(isLegacySurrealRecordId('workspace:⟨default⟩')).toBe(true);
		expect(isLegacySurrealRecordId('user:`alice`')).toBe(true);
		expect(isLegacySurrealRecordId(generateId())).toBe(false);
		expect(isLegacySurrealRecordId('plain-id')).toBe(false);
		expect(isLegacySurrealRecordId(null)).toBe(false);
	});
});
