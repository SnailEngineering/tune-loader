import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { atomicWriteJson, readJson } from './atomicJson';

/**
 * Server tokens per kid profile (and the grown-up's Plex sign-in), in userData/secrets.json (PLAN §3.3).
 * Values are encrypted with Electron safeStorage when available. On Linux without a keyring
 * (common on a Pi) safeStorage falls back to weak obfuscation; we accept that for a LAN media
 * token, log a warning, and record the mode in the file.
 *
 * The mode can change: a keychain is locked or missing one day and back the next. Sign-ins from
 * another mode can't be used, but stay in the file for when it returns. No other copy is ever
 * made of this file, readable or not: a kid can sign in again, and a copy could hold plain text.
 */

export interface Cipher {
  /** 'os' = OS keychain-backed, 'basic' = Electron's weak fallback, 'none' = plaintext (tests). */
  readonly mode: 'os' | 'basic' | 'none';
  encrypt(plain: string): Promise<string>;
  decrypt(cipherText: string): Promise<string>;
}

const Mode = z.enum(['os', 'basic', 'none']);
const Entries = z.record(z.string(), z.string());
const SecretsFile = z.object({
  schema: z.literal(1),
  mode: Mode,
  entries: Entries,
  /** By mode, what was written under another one. A key is in one place only. */
  others: z.partialRecord(Mode, Entries).optional(),
});
type SecretsFile = z.infer<typeof SecretsFile>;

export class SecretStore {
  private file: SecretsFile;
  /** Decrypted values, held in main-process memory only. */
  private plain = new Map<string, string>();
  /** The file couldn't be read: it is tried once more before anything is written over it. */
  private unread = false;
  private rereading: Promise<unknown> | null = null;

  constructor(
    private readonly path: string,
    private readonly cipher: Cipher,
  ) {
    this.file = { schema: 1, mode: cipher.mode, entries: {} };
  }

  /** `unreadable`: there were sign-ins, and they are lost. */
  async load(): Promise<'ok' | 'missing' | 'unreadable'> {
    const read = await readJson(this.path, (raw) => SecretsFile.parse(raw));
    this.unread = read.state === 'unreadable' || (read.state === 'ok' && !!read.err);
    if (read.state !== 'ok') return read.state;
    const { mode } = this.cipher;
    const others = { ...read.value.others, [read.value.mode]: read.value.entries };
    const entries = others[mode] ?? {};
    delete others[mode];
    this.file = { schema: 1, mode, entries, others };
    this.plain.clear();
    for (const [key, value] of Object.entries(this.file.entries)) {
      try {
        this.plain.set(key, await this.cipher.decrypt(value));
      } catch {
        /* undecryptable (e.g. keychain reset): treat as signed out */
      }
    }
    if (mode !== 'none' && Object.keys(others.none ?? {}).length) await this.protect(others.none!);
    return 'ok';
  }

  /** What had to be saved as plain text gets encrypted as soon as that works again. */
  private async protect(unprotected: Record<string, string>): Promise<void> {
    try {
      for (const [key, value] of Object.entries(unprotected))
        await this.keep(key, await plaintextCipher.decrypt(value));
      await this.persist();
    } catch {
      // Still in the file as it was, for the next start.
    }
  }

  private async keep(key: string, secret: string): Promise<void> {
    const encrypted = await this.cipher.encrypt(secret);
    this.forget(key);
    this.file.entries[key] = encrypted;
    this.plain.set(key, secret);
  }

  /** True if there was anything to forget. */
  private forget(key: string): boolean {
    this.plain.delete(key);
    let found = false;
    for (const entries of [this.file.entries, ...Object.values(this.file.others ?? {})]) {
      found ||= key in entries;
      delete entries[key];
    }
    return found;
  }

  private async readAgain(): Promise<void> {
    if (this.unread) this.rereading ??= this.load();
    await this.rereading;
    this.unread = false;
  }

  get(key: string): string | null {
    return this.plain.get(key) ?? null;
  }

  async set(key: string, secret: string): Promise<void> {
    await this.readAgain();
    await this.keep(key, secret);
    await this.persist();
  }

  async delete(key: string): Promise<void> {
    await this.readAgain();
    if (this.forget(key)) await this.persist();
  }

  keys(): string[] {
    return Object.keys(this.file.entries);
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await atomicWriteJson(this.path, this.file, { backup: false });
  }
}

export const plaintextCipher: Cipher = {
  mode: 'none',
  encrypt: async (s) => Buffer.from(s, 'utf8').toString('base64'),
  decrypt: async (s) => Buffer.from(s, 'base64').toString('utf8'),
};
