import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { atomicWriteJson, readJsonWithFallback } from './atomicJson';

/**
 * Server tokens per kid profile (and the grown-up's Plex sign-in), in userData/secrets.json (PLAN §3.3).
 * Values are encrypted with Electron safeStorage when available. On Linux without a keyring
 * (common on a Pi) safeStorage falls back to weak obfuscation; we accept that for a LAN media
 * token, log a warning, and record the mode in the file.
 */

export interface Cipher {
  /** 'os' = OS keychain-backed, 'basic' = Electron's weak fallback, 'none' = plaintext (tests). */
  readonly mode: 'os' | 'basic' | 'none';
  encrypt(plain: string): Promise<string>;
  decrypt(cipherText: string): Promise<string>;
}

const SecretsFile = z.object({
  schema: z.literal(1),
  mode: z.enum(['os', 'basic', 'none']),
  entries: z.record(z.string(), z.string()),
});
type SecretsFile = z.infer<typeof SecretsFile>;

export class SecretStore {
  private file: SecretsFile;
  /** Decrypted values, held in main-process memory only. */
  private plain = new Map<string, string>();

  constructor(
    private readonly path: string,
    private readonly cipher: Cipher,
  ) {
    this.file = { schema: 1, mode: cipher.mode, entries: {} };
  }

  async load(): Promise<void> {
    const read = await readJsonWithFallback(this.path, (raw) => SecretsFile.parse(raw));
    if (!read) return;
    // Secrets written under a different protection mode can't be decrypted: start clean.
    this.file =
      read.value.mode === this.cipher.mode
        ? read.value
        : { schema: 1, mode: this.cipher.mode, entries: {} };
    this.plain.clear();
    for (const [key, value] of Object.entries(this.file.entries)) {
      try {
        this.plain.set(key, await this.cipher.decrypt(value));
      } catch {
        /* undecryptable (e.g. keychain reset): treat as signed out */
      }
    }
  }

  get(key: string): string | null {
    return this.plain.get(key) ?? null;
  }

  async set(key: string, secret: string): Promise<void> {
    this.file.entries[key] = await this.cipher.encrypt(secret);
    this.plain.set(key, secret);
    await this.persist();
  }

  async delete(key: string): Promise<void> {
    delete this.file.entries[key];
    this.plain.delete(key);
    await this.persist();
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
