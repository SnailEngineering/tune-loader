import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings } from '@shared/schemas/settings';
import { SecretStore, plaintextCipher, type Cipher } from './secretStore';
import { SettingsStore } from './settingsStore';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'stores-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('SettingsStore', () => {
  it('starts from defaults and persists updates', async () => {
    const path = join(dir, 'settings.json');
    const a = new SettingsStore(path);
    expect((await a.load()).recoveredFrom).toBe('defaults');
    await a.update((s) => {
      s.profiles.push({ id: 'p1', name: 'Kid A', avatar: 'fox', color: '#FF7A00' });
    });
    const b = new SettingsStore(path);
    const { settings, recoveredFrom } = await b.load();
    expect(recoveredFrom).toBe('primary');
    expect(settings.profiles.map((p) => p.name)).toEqual(['Kid A']);
  });

  it('rejects invalid updates without changing state', async () => {
    const s = new SettingsStore(join(dir, 'settings.json'));
    await s.load();
    await expect(
      s.update((d) => {
        d.player.bitrate = 1;
      }),
    ).rejects.toThrow();
    expect(s.get()).toEqual({ ...defaultSettings(), deviceId: s.get().deviceId });
  });

  it('forgets the PIN as docs/INSTALL.md says, and survives a slip while doing it', async () => {
    const path = join(dir, 'settings.json');
    const a = new SettingsStore(path);
    await a.load();
    const pin = {
      algo: 'scrypt' as const,
      salt: 'c2FsdA==',
      hash: 'aGFzaA==',
      N: 16384,
      r: 8,
      p: 1,
    };
    await a.update((s) => {
      s.pin = pin;
    });
    await a.update((s) => {
      s.profiles.push({ id: 'p1', name: 'Kid A', avatar: 'fox', color: '#FF7A00' });
    });
    await a.update((s) => {
      s.ui.theme = 'dark';
    });
    const text = await readFile(path, 'utf8');
    const read = async () => (await new SettingsStore(path).load()).settings;
    const edited = text.replace(/"pin": \{[^}]*\}/, '"pin": null');
    expect(edited).toContain('"pin": null,\n');

    await writeFile(path, edited);
    expect(await read()).toEqual({ ...a.get(), pin: null });
    // The comma went too: the app goes on with the copy it made itself, PIN and all.
    await writeFile(path, edited.replace('"pin": null,', '"pin": null'));
    expect(await read()).toMatchObject({ pin, profiles: [{ name: 'Kid A' }] });
  });

  it('falls back to defaults on garbage', async () => {
    const path = join(dir, 'settings.json');
    await writeFile(path, 'not json');
    expect((await new SettingsStore(path).load()).recoveredFrom).toBe('defaults');
  });

  it('serializes concurrent writes', async () => {
    const s = new SettingsStore(join(dir, 'settings.json'));
    await s.load();
    await Promise.all(
      [1, 2, 3].map((n) =>
        s.update((d) => {
          d.profiles.push({ id: `p${n}`, name: `K${n}`, avatar: 'fox', color: '#000000' });
        }),
      ),
    );
    const reread = new SettingsStore(join(dir, 'settings.json'));
    expect((await reread.load()).settings.profiles).toHaveLength(3);
  });
});

describe('SecretStore', () => {
  it('round-trips and never writes the plain secret', async () => {
    const path = join(dir, 'secrets.json');
    const rot: Cipher = {
      mode: 'os',
      encrypt: async (s) => `enc:${[...s].reverse().join('')}`,
      decrypt: async (s) => [...s.slice(4)].reverse().join(''),
    };
    const a = new SecretStore(path, rot);
    await a.load();
    await a.set('profile:p1', 'token-123');
    expect(await readFile(path, 'utf8')).not.toContain('token-123');
    const b = new SecretStore(path, rot);
    await b.load();
    expect(b.get('profile:p1')).toBe('token-123');
    await b.delete('profile:p1');
    expect(b.get('profile:p1')).toBeNull();
  });

  it('drops secrets written under a different protection mode', async () => {
    const path = join(dir, 'secrets.json');
    const a = new SecretStore(path, plaintextCipher);
    await a.set('k', 'v');
    const b = new SecretStore(path, { ...plaintextCipher, mode: 'os' });
    await b.load();
    expect(b.get('k')).toBeNull();
  });
});
