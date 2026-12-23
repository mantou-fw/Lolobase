import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const PASSWORD_KEY_LENGTH = 64;
/** Valid scrypt-shaped dummy hash used to equalize sign-in timing for unknown emails. */
export const DUMMY_PASSWORD_HASH = `scrypt$${'0'.repeat(32)}$${'0'.repeat(PASSWORD_KEY_LENGTH * 2)}`;

const scryptAsync = promisify(scryptCallback) as (
	password: string | Buffer,
	salt: string | Buffer,
	keylen: number
) => Promise<Buffer>;

/** Hash a password with scrypt + per-user random salt (never stored in plaintext). */
export async function hashNativePassword(password: string): Promise<string> {
	const salt = randomBytes(16).toString('hex');
	const derived = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
	return `scrypt$${salt}$${derived.toString('hex')}`;
}

/** Verify legacy/native `scrypt$<32-hex-salt>$<128-hex-derived>` password hashes. */
export async function verifyNativePassword(
	password: string,
	storedHash: string | null | undefined
): Promise<boolean> {
	if (!storedHash) return false;
	const [scheme, salt, hexHash] = storedHash.split('$');
	if (scheme !== 'scrypt' || !salt || !hexHash) return false;

	let expected: Buffer;
	try {
		expected = Buffer.from(hexHash, 'hex');
	} catch {
		return false;
	}
	if (expected.length === 0) return false;

	const actual = await scryptAsync(password, salt, expected.length);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}
