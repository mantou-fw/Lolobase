import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { getServerConfig } from '../config/env.js';

export const SESSION_COOKIE_NAME = 'wiki_kb_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

function sha256Buffer(value: string): Buffer {
	return createHash('sha256').update(value, 'utf8').digest();
}

function signPayload(payload: string, secret: string): string {
	return createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
}

export function isPassphraseProtectionEnabled(): boolean {
	return getServerConfig().adminPassphrase.length > 0;
}

export function verifyAdminPassphrase(candidate: string): boolean {
	const expected = getServerConfig().adminPassphrase;
	if (!expected) return true;
	return timingSafeEqual(sha256Buffer(candidate), sha256Buffer(expected));
}

export function createSessionToken(nowMs = Date.now()): string {
	const { sessionSecret } = getServerConfig();
	const expiresAt = nowMs + SESSION_TTL_MS;
	const payload = `local.${expiresAt}`;
	const signature = signPayload(payload, sessionSecret);
	return `${payload}.${signature}`;
}

export function verifySessionToken(token: string | undefined, nowMs = Date.now()): boolean {
	if (!isPassphraseProtectionEnabled()) return true;
	if (!token) return false;

	const parts = token.split('.');
	if (parts.length !== 3) return false;

	const [subject, expiresRaw, providedSig] = parts;
	if (subject !== 'local') return false;

	const expiresAt = Number(expiresRaw);
	if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) return false;

	const { sessionSecret } = getServerConfig();
	const expectedSig = signPayload(`${subject}.${expiresRaw}`, sessionSecret);
	const providedBuf = Buffer.from(providedSig, 'utf8');
	const expectedBuf = Buffer.from(expectedSig, 'utf8');
	if (providedBuf.length !== expectedBuf.length) return false;

	return timingSafeEqual(providedBuf, expectedBuf);
}
