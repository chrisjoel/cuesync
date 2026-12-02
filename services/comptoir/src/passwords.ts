import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/** Same slow scrypt as dev-auth. Stealing the file does not give the password cheaply. */
export async function hashPassword(password: string, salt = randomBytes(16)) {
  const hash = await scrypt(password, salt, 32);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

export async function verifyPassword(
  password: string,
  stored: { salt: string; hash: string },
): Promise<boolean> {
  const candidate = await scrypt(password, Buffer.from(stored.salt, 'hex'), 32);
  const expected = Buffer.from(stored.hash, 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

/** Compared when the phone is unknown, so the missing account costs a full scrypt. */
export const DUMMY = { salt: '00'.repeat(16), hash: '00'.repeat(32) };
