import { randomUUID } from 'node:crypto';
import path from 'node:path';

const SAFE_EXT_RE = /^\.[a-z0-9]{1,10}$/i;

export function sanitizeOriginalFileName(rawName: string): string {
	const base = path.basename(rawName).replace(/[^\w.\-\s()]/g, '_').trim();
	return base.slice(0, 140) || 'untitled';
}

export function generateSafeStoredName(originalFileName: string): string {
	const ext = path.extname(originalFileName).toLowerCase();
	const safeExt = SAFE_EXT_RE.test(ext) ? ext : '.bin';
	return `${randomUUID()}${safeExt}`;
}

export function resolveSafeAssetPath(assetsDir: string, storedName: string): string {
	if (
		!storedName ||
		storedName.includes('/') ||
		storedName.includes('\\') ||
		storedName.includes('..')
	) {
		throw new Error('Invalid stored asset name');
	}
	const resolvedRoot = path.resolve(assetsDir);
	const resolvedTarget = path.resolve(resolvedRoot, storedName);
	if (!resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
		throw new Error('Asset path escapes configured storage directory');
	}
	return resolvedTarget;
}
