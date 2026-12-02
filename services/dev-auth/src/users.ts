import { randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import type { Role } from '@cuesync/contracts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export interface UserRecord {
  id: string;
  username: string; // lower-case, unique
  displayName: string;
  roles: Role[];
  salt: string; // hex
  hash: string; // hex
  createdAt: number;
}

/** scrypt is a deliberately slow, memory-hard password hash: stealing the file does not give passwords cheaply. */
export async function hashPassword(password: string, salt = randomBytes(16)) {
  const hash = await scrypt(password, salt, 32);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

export async function verifyPassword(
  password: string,
  user: Pick<UserRecord, 'salt' | 'hash'>,
): Promise<boolean> {
  const candidate = await scrypt(password, Buffer.from(user.salt, 'hex'), 32);
  const expected = Buffer.from(user.hash, 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

/** A hash to compare against when the username does not exist, so "unknown user" costs the same time as "wrong password". */
export const DUMMY = { salt: '00'.repeat(16), hash: '00'.repeat(32) };

export class UserStore {
  private readonly byName = new Map<string, UserRecord>();

  /** `file` = where to persist (JSON). Omit for a purely in-memory store (tests). */
  constructor(private readonly file?: string) {}

  async load(): Promise<void> {
    if (!this.file) return;
    try {
      const rows = JSON.parse(await readFile(this.file, 'utf8')) as UserRecord[];
      for (const u of rows) this.byName.set(u.username, u);
    } catch {
      /* first run: no file yet */
    }
  }

  private async save(): Promise<void> {
    if (!this.file) return;
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify([...this.byName.values()], null, 2));
    await rename(tmp, this.file); // atomic replace: a crash never leaves half a file
  }

  find(username: string): UserRecord | undefined {
    return this.byName.get(username.toLowerCase());
  }

  async create(input: {
    username: string;
    displayName: string;
    password: string;
    roles: Role[];
  }): Promise<UserRecord | null> {
    const username = input.username.toLowerCase();
    if (this.byName.has(username)) return null;
    const { salt, hash } = await hashPassword(input.password);
    const user: UserRecord = {
      id: randomUUID(),
      username,
      displayName: input.displayName,
      roles: input.roles,
      salt,
      hash,
      createdAt: Date.now(),
    };
    this.byName.set(username, user);
    await this.save();
    return user;
  }
}
