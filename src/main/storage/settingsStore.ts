import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { defaultSettings, migrateSettings, Settings } from '@shared/schemas/settings';
import { atomicWriteJson, readJsonWithFallback } from './atomicJson';

/**
 * userData/settings.json (PLAN §3.3). Reads fall back to .bak/.tmp; an unreadable file yields
 * defaults (the first-run wizard then runs again) rather than a crash.
 */
export class SettingsStore {
  private current: Settings = defaultSettings();
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async load(): Promise<{
    settings: Settings;
    recoveredFrom: 'primary' | 'backup' | 'tmp' | 'defaults';
  }> {
    const read = await readJsonWithFallback(this.path, migrateSettings);
    this.current = read?.value ?? defaultSettings();
    return { settings: this.get(), recoveredFrom: read?.from ?? 'defaults' };
  }

  get(): Settings {
    return structuredClone(this.current);
  }

  /** Apply a change, validate it, and persist. Writes are serialized. */
  async update(mutate: (draft: Settings) => void): Promise<Settings> {
    const draft = this.get();
    mutate(draft);
    const next = Settings.parse(draft);
    this.current = next;
    const write = this.writing.then(async () => {
      await mkdir(dirname(this.path), { recursive: true });
      await atomicWriteJson(this.path, next);
    });
    this.writing = write.catch(() => undefined);
    await write;
    return this.get();
  }
}
