import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

/** Root may read anything, and Windows has no such permissions. */
const canLock = process.platform !== 'win32' && process.getuid?.() !== 0;
const lock = (paths: string[], mode = 0o000) => Promise.all(paths.map((p) => chmod(p, mode)));

describe('SettingsStore', () => {
  it('starts from defaults and persists updates', async () => {
    const path = join(dir, 'settings.json');
    const a = new SettingsStore(path);
    expect((await a.load()).recoveredFrom).toBe('missing');
    expect(a.lost).toBe(false);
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
    // Saving something then keeps the edit under another name, and that copy as it is.
    const backup = await readFile(`${path}.bak`, 'utf8');
    const c = new SettingsStore(path);
    await c.load();
    await c.update((s) => {
      s.ui.theme = 'light';
    });
    expect(await readFile(`${path}.bak`, 'utf8')).toBe(backup);
    const kept = (await readdir(dir)).filter((n) => n.startsWith('settings.unreadable-'));
    expect(kept).toHaveLength(1);
  });

  it('falls back to defaults on garbage, says so, and keeps the garbage', async () => {
    const path = join(dir, 'settings.json');
    await writeFile(path, 'not json');
    const s = new SettingsStore(path);
    expect((await s.load()).recoveredFrom).toBe('unreadable');
    expect(s.lost).toBe(true);
    // Nothing is touched until there is something to save.
    expect(await readdir(dir)).toEqual(['settings.json']);
    await s.update((d) => {
      d.ui.theme = 'dark';
    });
    expect(s.lost).toBe(false);
    const kept = (await readdir(dir)).find((n) => n.startsWith('settings.unreadable-'))!;
    expect(await readFile(join(dir, kept), 'utf8')).toBe('not json');
  });

  it.runIf(canLock)('keeps the old ones if only the disk failed when it started', async () => {
    const path = join(dir, 'settings.json');
    const old = new SettingsStore(path);
    for (const theme of ['light', 'dark'] as const)
      await old.update((s) => void (s.ui.theme = theme));
    const both = [path, `${path}.bak`];
    const before = await readFile(path, 'utf8');
    await lock(both);
    const store = new SettingsStore(path);
    expect((await store.load()).recoveredFrom).toBe('unreadable');
    // By now it could be read again.
    await lock(both, 0o600);
    for (let i = 0; i < 3; i++) await store.update(() => undefined);
    const kept = (await readdir(dir)).filter((n) => n.startsWith('settings.unreadable-')).sort();
    expect(kept).toHaveLength(2);
    expect(await readFile(join(dir, kept[1]!), 'utf8')).toBe(before);
  });

  it.runIf(canLock)('keeps the newest if the backup had to stand in for it', async () => {
    const path = join(dir, 'settings.json');
    const old = new SettingsStore(path);
    for (const theme of ['light', 'dark'] as const)
      await old.update((s) => void (s.ui.theme = theme));
    const newest = await readFile(path, 'utf8');
    await lock([path]);
    const store = new SettingsStore(path);
    expect((await store.load()).recoveredFrom).toBe('backup');
    await lock([path], 0o600);
    for (let i = 0; i < 2; i++) await store.update(() => undefined);
    const kept = (await readdir(dir)).filter((n) => n.startsWith('settings.unreadable-')).sort();
    expect(await readFile(join(dir, kept.at(-1)!), 'utf8')).toBe(newest);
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

  /** A keychain, which can be locked: then what it wrote can't be read. */
  const keychain: Cipher = {
    mode: 'os',
    encrypt: async (s) => `os:${[...s].reverse().join('')}`,
    decrypt: async (s) => {
      if (!s.startsWith('os:')) throw new Error('not ours');
      return [...s.slice(3)].reverse().join('');
    },
  };
  const opened = async (path: string, cipher: Cipher) => {
    const store = new SecretStore(path, cipher);
    const state = await store.load();
    return { store, state };
  };

  it('keeps what another protection mode wrote, until that is back', async () => {
    const path = join(dir, 'secrets.json');
    const a = new SecretStore(path, keychain);
    await a.set('ava', 'token-a');
    await a.set('ben', 'token-b');
    await a.set('cleo', 'token-c');
    const basic = { ...plaintextCipher, mode: 'basic' as const };
    const { store: b } = await opened(path, basic);
    expect(b.get('ava')).toBeNull();
    await b.set('ava', 'token-new'); // signed in again meanwhile
    await b.delete('ben'); // removed meanwhile
    const { store: c } = await opened(path, keychain);
    expect(['ava', 'ben', 'cleo'].map((k) => c.get(k))).toEqual([null, null, 'token-c']);
    expect((await opened(path, basic)).store.get('ava')).toBe('token-new');
  });

  it('encrypts what had to be saved as plain text once it can', async () => {
    const path = join(dir, 'secrets.json');
    await new SecretStore(path, plaintextCipher).set('ava', 'token-a');
    const plain = await plaintextCipher.encrypt('token-a');
    expect(await readFile(path, 'utf8')).toContain(plain);
    const { store } = await opened(path, keychain);
    expect(store.get('ava')).toBe('token-a');
    expect(await readFile(path, 'utf8')).not.toContain(plain);
    expect((await opened(path, keychain)).store.get('ava')).toBe('token-a');
  });

  it.runIf(canLock)('tries an unreadable file once more before writing over it', async () => {
    const path = join(dir, 'secrets.json');
    const old = new SecretStore(path, plaintextCipher);
    await old.set('ava', 'one');
    await old.set('ben', 'two');
    await lock([path]);
    const store = new SecretStore(path, plaintextCipher);
    expect(await store.load()).toBe('unreadable');
    await lock([path], 0o600);
    await Promise.all([store.set('ava', 'new'), store.set('cat', 'three')]);
    const after = new SecretStore(path, plaintextCipher);
    await after.load();
    expect(['ava', 'ben', 'cat'].map((k) => after.get(k))).toEqual(['new', 'two', 'three']);
    expect(await readdir(dir)).toEqual(['secrets.json']);
  });

  it('says when the file is unreadable, and never copies it', async () => {
    const path = join(dir, 'secrets.json');
    expect((await opened(path, keychain)).state).toBe('missing');
    await writeFile(path, '{"mode": "none", "entries": {"ava": "dG9');
    const { store, state } = await opened(path, keychain);
    expect(state).toBe('unreadable');
    await store.set('ava', 'token-a');
    expect(await readdir(dir)).toEqual(['secrets.json']);
  });
});
