import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { atomicWriteJson, readJsonWithFallback } from './atomicJson';

/**
 * Jellyfin tokens per kid profile, in userData/secrets.json (PLAN §3.3).
 * Values are encrypted with Electron safeStorage when available. On Linux without a keyring
 * (common on a Pi) safeStorage falls back to weak obfuscation; we accept that for a LAN media
 * token, log a warning, and record the mode in the file.
 */

export interface Cipher {
  /** 'os' = OS keychain-backed, 'basic' = Electron's weak fallback, 'none' = plaintext (tests). */
  readonly mode: 'os' | 'basic' | 'none';
  encrypt(plain: string): string;
  decrypt(cipherText: string): string;
}

const SecretsFile = z.object({
  schema: z.literal(1),
  mode: z.enum(['os', 'basic', 'none']),
  entries: z.record(z.string(), z.string()),
});
type SecretsFile = z.infer<typeof SecretsFile>;

export class SecretStore {
  private file: SecretsFile;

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
  }

  get(key: string): string | null {
    const value = this.file.entries[key];
    if (value === undefined) return null;
    try {
      return this.cipher.decrypt(value);
    } catch {
      return null;
    }
  }

  async set(key: string, secret: string): Promise<void> {
    this.file.entries[key] = this.cipher.encrypt(secret);
    await this.persist();
  }

  async delete(key: string): Promise<void> {
    delete this.file.entries[key];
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
  encrypt: (s) => Buffer.from(s, 'utf8').toString('base64'),
  decrypt: (s) => Buffer.from(s, 'base64').toString('utf8'),
};
