import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { defaultSettings, migrateSettings, Settings } from '@shared/schemas/settings';
import { atomicWriteJson, readJson, type ReadSource } from './atomicJson';

/**
 * userData/settings.json (PLAN §3.3). Reads fall back to .bak/.tmp; an unreadable file yields
 * defaults (the first-run wizard then runs again, and says why) rather than a crash. It is kept
 * under another name once new settings are saved.
 */
export class SettingsStore {
  private current: Settings = defaultSettings();
  private writing: Promise<void> = Promise.resolve();
  private unreadable = false;
  /** A file couldn't be read at the start: what is there is put by at the first save. */
  private putByFirst = false;

  constructor(private readonly path: string) {}

  async load(): Promise<{
    settings: Settings;
    recoveredFrom: ReadSource | 'missing' | 'unreadable';
  }> {
    const read = await readJson(this.path, migrateSettings);
    const ok = read.state === 'ok';
    this.current = ok ? read.value : defaultSettings();
    this.unreadable = read.state === 'unreadable';
    // Older settings from the backup count too: the newer file may be fine.
    this.putByFirst = this.unreadable || (read.state === 'ok' && !!read.err);
    return { settings: this.get(), recoveredFrom: ok ? read.from : read.state };
  }

  /** There were settings, but they couldn't be read, and nothing has been saved since. */
  get lost(): boolean {
    return this.unreadable;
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
      await atomicWriteJson(this.path, next, {
        keepUnreadable: migrateSettings,
        startOver: this.putByFirst,
      });
      this.unreadable = false;
      this.putByFirst = false;
    });
    this.writing = write.catch(() => undefined);
    await write;
    return this.get();
  }
}
