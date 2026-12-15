import { RecordId } from 'surrealdb';

export function toIdString(value: unknown): string {
	if (typeof value === 'string') return value;
	if (value instanceof RecordId) return value.toString();
	if (value && typeof value === 'object' && 'toString' in value) {
		return String(value);
	}
	return '';
}

export function toRecordId(idOrTable: string, key?: string): RecordId {
	if (key !== undefined) {
		return new RecordId(idOrTable, key);
	}
	const colonIndex = idOrTable.indexOf(':');
	if (colonIndex === -1) {
		throw new Error(`Invalid record ID format: ${idOrTable}`);
	}
	const table = idOrTable.slice(0, colonIndex);
	const rawKey = idOrTable.slice(colonIndex + 1).replace(/^⟨|⟩$/g, '');
	return new RecordId(table, rawKey);
}

// Caller-supplied IDs must belong to the entity the repository operates on.
export function entityId(table: string, id: string): RecordId {
	if (!id.startsWith(`${table}:`) || id.length === table.length + 1) {
		throw new Error(`Invalid ${table} record ID`);
	}
	return toRecordId(id);
}

export function toIsoString(value: unknown): string {
	if (typeof value === 'string') return value;
	if (value instanceof Date) return value.toISOString();
	if (value && typeof value === 'object' && 'toISOString' in value) {
		const candidate = value as { toISOString: () => string };
		return candidate.toISOString();
	}
	return new Date().toISOString();
}
