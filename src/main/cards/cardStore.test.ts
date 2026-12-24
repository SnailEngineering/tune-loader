import { existsSync } from 'node:fs';
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { selectionKey, type CardManifest } from '@shared/schemas/manifest';
import { fakeSource, fakeTrack } from '../../../test/unit-helpers';
import type { VolumeInfo } from '../devices/types';
import { PRESETS } from '../sync/presets';
import { runSync } from '../sync/engine';
import { CardListError, CardStore, CardSwappedError, manifestPath } from './cardStore';

let base: string;
let mount: string;
let backups: string;
const volume = (uuid?: string): VolumeInfo => ({
  id: uuid ?? 'v',
  devicePath: '/dev/x',
  wholeDisk: 'x',
  mountPoint: '',
  label: 'CARD',
  fsType: 'vfat',
  sizeBytes: 1000,
  removable: true,
  internal: false,
  virtual: false,
  writable: true,
  bus: 'USB',
  hostsSystem: false,
  volumeUuid: uuid,
});
const owner = {
  profileId: 'p1',
  name: 'Ava',
  avatar: 'fox',
  color: '#FF7A00',
  account: { source: 'jellyfin' as const, serverId: 's1', userId: 'u1' },
};
const layout = {
  preset: 'innioasis-y2',
  musicRoot: 'Music',
  asciiOnly: false,
  sanitizerVersion: 1,
};

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'cards-'));
  mount = join(base, 'CARD');
  backups = join(base, 'userData', 'cards');
  await mkdir(mount);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('CardStore', () => {
  it('an empty card has no manifest', async () => {
    expect(await new CardStore(backups, '0.0.1').read(mount)).toBeNull();
  });

  it('claims a card, writes README, never-index marker and a backup', async () => {
    const store = new CardStore(backups, '0.0.1', () => new Date('2026-12-10T00:00:00Z'));
    const m = await store.claim(
      mount,
      volume('UUID-1'),
      owner,
      { source: 'jellyfin', id: 's1', name: 'Home' },
      layout,
    );
    expect(m.owner.name).toBe('Ava');
    expect(m.cardId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await readFile(join(mount, '.offline-syncer', 'README.txt'), 'utf8')).toContain(
      'Tune Loader',
    );
    expect(existsSync(join(mount, '.metadata_never_index'))).toBe(true);
    expect(existsSync(join(backups, `${m.cardId}.json`))).toBe(true);
    expect((await store.read(mount))?.manifest.cardId).toBe(m.cardId);
  });

  it('save bumps updatedAt and keeps the previous version as .bak', async () => {
    let t = 0;
    const store = new CardStore(
      backups,
      '0.0.1',
      () => new Date(Date.UTC(2026, 11, 10, 0, 0, t++)),
    );
    const m = await store.claim(
      mount,
      volume(),
      owner,
      { source: 'jellyfin', id: 's1', name: 'Home' },
      layout,
    );
    const saved = await store.save(mount, { ...m, owner: { ...m.owner, name: 'Ava B' } });
    expect(saved.updatedAt > m.updatedAt).toBe(true);
    expect(existsSync(`${manifestPath(mount)}.bak`)).toBe(true);
  });

  it('recovers from a corrupted manifest via .bak', async () => {
    const store = new CardStore(backups, '0.0.1');
    const m = await store.claim(
      mount,
      volume(),
      owner,
      { source: 'jellyfin', id: 's1', name: 'Home' },
      layout,
    );
    await store.save(mount, m);
    await writeFile(manifestPath(mount), '{ broken');
    expect((await store.read(mount))?.from).toBe('backup');
  });

  it('finds a userData backup by volume UUID when the card lost its manifest', async () => {
    const store = new CardStore(backups, '0.0.1');
    const m = await store.claim(
      mount,
      volume('UUID-9'),
      owner,
      { source: 'jellyfin', id: 's1', name: 'Home' },
      layout,
    );
    // A copy with no songs is no longer offered to a card without a list, so give it one.
    await mkdir(join(mount, 'Music'), { recursive: true });
    await writeFile(join(mount, 'Music/a.mp3'), 'song');
    await store.save(mount, {
      ...m,
      files: [
        {
          path: 'Music/a.mp3',
          source: 'jellyfin',
          serverId: 's1',
          itemId: 't1',
          ownedBy: ['jellyfin:s1:MusicAlbum:a'],
          size: 4,
          origin: { container: 'flac' },
          output: { codec: 'mp3', transcoded: true },
          writtenAt: m.updatedAt,
        },
      ],
    });
    await rm(join(mount, '.offline-syncer'), { recursive: true });
    expect(await store.read(mount)).toBeNull();
    expect((await store.findBackupFor(mount, volume('UUID-9')))?.cardId).toBe(m.cardId);
    expect(await store.findBackupFor(mount, volume('OTHER'))).toBeNull();
  });
});

const server = { source: 'jellyfin' as const, id: 's1', name: 'Home' };

/** A claimed card, and the text of its list. */
async function claimed(store = new CardStore(backups, '0.0.1')) {
  const m = await store.claim(mount, volume('U'), owner, server, layout);
  return { store, m, good: await readFile(manifestPath(mount), 'utf8') };
}

/** Make the three list files exactly these (null: no such file). */
async function lists(main: string | null, bak: string | null = null, tmp: string | null = null) {
  await mkdir(join(mount, '.offline-syncer'), { recursive: true });
  for (const [suffix, text] of [
    ['', main],
    ['.bak', bak],
    ['.tmp', tmp],
  ] as const) {
    await rm(`${manifestPath(mount)}${suffix}`, { force: true });
    if (text !== null) await writeFile(`${manifestPath(mount)}${suffix}`, text);
  }
}

/** Every list file on the card, byte for byte. */
async function bytes() {
  const dir = join(mount, '.offline-syncer');
  const names = (await readdir(dir)).sort();
  return Promise.all(names.map(async (n) => [n, await readFile(join(dir, n), 'utf8')]));
}

describe('what state a card list is in', () => {
  const newer = (good: string) => good.replace('"schema": 2', '"schema": 3');
  const cut = (good: string) => good.slice(0, good.length / 2);
  type Files = (good: string) => [string | null, (string | null)?, (string | null)?];
  const table: [string, Files, string][] = [
    ['no list at all', () => [null], 'none'],
    ['a valid list', (g) => [g], 'ok'],
    ['a valid list and a newer .bak', (g) => [g, newer(g)], 'ok'],
    ['no main, valid .bak', (g) => [null, g], 'ok'],
    ['cut off main, valid .tmp', (g) => [cut(g), null, g], 'ok'],
    ['a newer main', (g) => [newer(g)], 'newer'],
    ['a newer main and an older valid .bak', (g) => [newer(g), g], 'newer'],
    ['a newer main that is also cut off', (g) => [cut(newer(g)), g], 'newer'],
    ['invalid main, newer .bak', (g) => ['{ broken', newer(g)], 'newer'],
    ['no main, valid .bak, newer .tmp', (g) => [null, g, newer(g)], 'newer'],
    ['cut off main only', (g) => [cut(g)], 'damaged'],
    ['nothing valid', (g) => ['', cut(g), '{}'], 'damaged'],
  ];
  it.each(table)('%s: %s', async (_name, files, state) => {
    const { store, good } = await claimed();
    await lists(...files(good));
    expect((await store.inspect(mount)).state).toBe(state);
  });

  it('a list that cannot be read is unreadable, never missing', async () => {
    const { store, good } = await claimed();
    await lists(good, good);
    await chmod(manifestPath(mount), 0o000);
    expect((await store.inspect(mount)).state).toBe('unreadable');
    await expect(store.read(mount)).rejects.toThrow(CardListError);
    await chmod(manifestPath(mount), 0o644);
  });

  it('a README on its own is no list', async () => {
    await mkdir(join(mount, '.offline-syncer'));
    await writeFile(join(mount, '.offline-syncer', 'README.txt'), 'x');
    expect((await new CardStore(backups, '0.0.1').inspect(mount)).state).toBe('none');
  });

  it('a damaged list still tells which card it was', async () => {
    const { store, m, good } = await claimed();
    await lists(cut(good));
    expect(await store.inspect(mount)).toEqual({ state: 'damaged', cardId: m.cardId });
  });
});

describe('never overwriting a list', () => {
  const newer = (good: string) => good.replace('"schema": 2', '"schema": 3');

  it.each([
    ['ok', (g: string) => [g]],
    ['newer', (g: string) => [newer(g), g]],
    ['damaged', () => ['{ broken']],
  ] as [string, (good: string) => [string, string?]][])(
    'claim refuses a card whose list is %s',
    async (_state, files) => {
      const { store, good } = await claimed();
      await lists(...files(good));
      const before = await bytes();
      await expect(store.claim(mount, volume('U'), owner, server, layout)).rejects.toThrow(
        CardListError,
      );
      expect(await bytes()).toEqual(before);
    },
  );

  it('save refuses a list written by a newer version', async () => {
    const { store, m, good } = await claimed();
    await lists(newer(good));
    const before = await bytes();
    await expect(store.save(mount, m)).rejects.toThrow(CardListError);
    expect(await bytes()).toEqual(before);
  });

  it('save refuses another card that turned up at the same place', async () => {
    const { store, m, good } = await claimed();
    await lists(good.replace(m.cardId, '00000000-0000-4000-8000-000000000000'));
    const before = await bytes();
    await expect(store.save(mount, m)).rejects.toThrow(CardSwappedError);
    expect(await bytes()).toEqual(before);
  });

  it('save still writes over a damaged or missing list', async () => {
    const { store, m } = await claimed();
    await lists('{ broken');
    await store.save(mount, m);
    await lists(null);
    await store.save(mount, m);
    expect((await store.inspect(mount)).state).toBe('ok');
  });
});

/** Every file on the card but our own list, as path → bytes. */
async function contents() {
  const all = await readdir(mount, { recursive: true, withFileTypes: true });
  const out: Record<string, string> = {};
  for (const e of all) {
    const path = join(e.parentPath, e.name);
    if (e.isFile() && !path.includes('.offline-syncer'))
      out[path.slice(mount.length + 1)] = await readFile(path, 'base64');
  }
  return out;
}

const albums = Object.fromEntries(
  ['Keep', 'Gone', 'Redone'].map((a) => [a, [fakeTrack(a, 1), fakeTrack(a, 2)]]),
);
const source = fakeSource(albums, { trip: [albums['Keep']![0]!, albums['Gone']![0]!] });
const pick = (type: 'MusicAlbum' | 'Playlist', id: string) => ({
  source: 'folder' as const,
  serverId: 's',
  type,
  id,
  name: id,
  addedAt: '2026-12-10T00:00:00.000Z',
});

const load = (store: CardStore, manifest: CardManifest) =>
  runSync(manifest, {
    source,
    cards: store,
    mount,
    stagingRoot: join(base, 'staging'),
    preset: PRESETS['innioasis-y2']!,
    bitrate: 320_000,
  });

/** A card with three albums and a playlist loaded on it. */
async function loaded() {
  const { store, m } = await claimed();
  const selections = [
    ...Object.keys(albums).map((a) => pick('MusicAlbum', a)),
    pick('Playlist', 'trip'),
  ];
  const result = await load(store, { ...m, selections });
  if (result.status !== 'done') throw new Error(result.status);
  return { store, manifest: result.manifest };
}

const backupFile = (m: CardManifest) => join(backups, `${m.cardId}.json`);

describe('restoring a list from this computer', () => {
  it('deletes and overwrites nothing, then or at the next load', async () => {
    const { store, manifest } = await loaded();
    const paths = (album: string) =>
      manifest.files.filter((f) => f.albumId === album).map((f) => f.path);
    const [kept, missing] = paths('Keep') as [string, string];
    const changed = paths('Redone');
    expect(manifest.artwork?.length).toBe(3);

    // The copy here is from before: it still wants things taken off and a write undone.
    const taken = pick('MusicAlbum', 'Gone');
    const stale: CardManifest = {
      ...manifest,
      selections: manifest.selections.map((s) => ({
        ...s,
        remove: selectionKey(s) === selectionKey(taken) ? true : undefined,
        content: { hash: 'h', songs: 2 },
        loaded: 'h',
        failedSongs: 1,
      })),
      removeOther: ['Music/Mine'],
      inProgress: { jobId: 'j', startedAt: manifest.updatedAt, pending: ['Music/Mine/half.mp3'] },
    };
    await writeFile(backupFile(manifest), JSON.stringify(stale));

    // Since then: another computer's songs, a playlist it changed, and files that differ.
    await mkdir(join(mount, 'Music/Mine'), { recursive: true });
    await writeFile(join(mount, 'Music/Mine/half.mp3'), 'theirs');
    await appendFile(join(mount, 'Playlists/trip.m3u'), '../Music/Mine/half.mp3\r\n');
    for (const path of changed) await appendFile(join(mount, path), 'changed');
    await rm(join(mount, missing));
    await lists('{ broken', '{ also broken');
    const before = await contents();

    const restored = (await store.restore(mount, volume('U')))!;
    expect(await contents()).toEqual({ ...before });
    expect(restored.cardId).toBe(manifest.cardId);
    expect(restored.files.map((f) => f.path).sort()).toEqual([kept, ...paths('Gone')].sort());
    expect(restored.selections.some((s) => s.remove)).toBe(false);
    // Checked again: what the copy thought was loaded may not be.
    for (const s of restored.selections)
      expect([s.content, s.loaded, s.failedSongs]).toEqual([undefined, undefined, undefined]);
    expect(restored.removeOther).toBeUndefined();
    expect(restored.inProgress).toBeNull();
    expect(await readFile(join(mount, '.offline-syncer/manifest.damaged.json'), 'utf8')).toBe(
      '{ broken',
    );
    expect(await readFile(join(mount, '.offline-syncer/manifest.damaged.bak.json'), 'utf8')).toBe(
      '{ also broken',
    );

    const result = await load(store, restored);
    expect(result).toMatchObject({ status: 'done', removed: 0, failed: [] });
    const after = await contents();
    for (const [path, bytes] of Object.entries(before))
      expect([path, after[path]]).toEqual([path, bytes]);
    // What was missing or different is loaded again, beside what is there.
    expect(after[missing]).toBeDefined();
    expect(Object.keys(after).length).toBeGreaterThan(Object.keys(before).length + changed.length);
  });

  it('takes the copy that matches the card best, not the first', async () => {
    const { store, manifest } = await loaded();
    const older = { ...manifest, cardId: '00000000-0000-4000-8000-000000000001', files: [] };
    await writeFile(backupFile(older), JSON.stringify(older));
    const some = {
      ...manifest,
      cardId: '00000000-0000-4000-8000-000000000002',
      files: manifest.files.slice(0, 2),
    };
    await writeFile(backupFile(some), JSON.stringify(some));
    await rm(join(mount, '.offline-syncer'), { recursive: true });
    expect((await store.findBackupFor(mount, volume('U')))?.cardId).toBe(manifest.cardId);
    // The damaged text says which card it was.
    expect((await store.findBackupFor(mount, volume('U'), some.cardId))?.cardId).toBe(some.cardId);
  });

  it('does not offer the list of a card that has been wiped since', async () => {
    const { store } = await loaded();
    await rm(join(mount, 'Music'), { recursive: true });
    await rm(join(mount, '.offline-syncer'), { recursive: true });
    expect(await store.findBackupFor(mount, volume('U'))).toBeNull();
    expect(await store.restore(mount, volume('U'))).toBeNull();
    expect((await store.inspect(mount)).state).toBe('none');
  });

  it('offers a copy with no songs only to the damaged card it belongs to', async () => {
    const { store, m } = await claimed();
    expect(m.files).toEqual([]);
    const offered = async () => store.restorable(mount, volume('U'), await store.inspect(mount));

    await lists('{ broken', '{ also broken');
    // The card ID can't be read from this damage, so only the volume says it may be this card.
    expect(await offered()).toBeNull();
    await lists(`{"cardId": "${m.cardId}", broken`, '{ also broken');
    expect(await offered()).toMatchObject({ name: m.owner.name, songs: 0 });

    await rm(join(mount, '.offline-syncer'), { recursive: true });
    expect(await offered()).toBeNull();
    expect(await store.restore(mount, volume('U'))).toBeNull();
    expect((await store.inspect(mount)).state).toBe('none');
  });

  it('is refused for a card whose list is readable or newer', async () => {
    const { store, good } = await claimed();
    for (const text of [good, good.replace('"schema": 2', '"schema": 3')]) {
      await lists(text);
      await expect(store.restore(mount, volume('U'))).rejects.toThrow(CardListError);
      expect(await readFile(manifestPath(mount), 'utf8')).toBe(text);
    }
  });
});

describe('setting a damaged card up again', () => {
  it('puts the old list files by, then claims', async () => {
    const { store, m } = await claimed();
    await lists('{ broken', '{ also broken');
    const next = await store.startOver(mount, volume('U'), owner, server, layout);
    expect(next.cardId).not.toBe(m.cardId);
    const aside = (name: string) => readFile(join(mount, '.offline-syncer', name), 'utf8');
    expect(await aside('manifest.damaged.json')).toBe('{ broken');
    expect(await aside('manifest.damaged.bak.json')).toBe('{ also broken');
    expect((await store.inspect(mount)).state).toBe('ok');
  });

  it('is only for a damaged list', async () => {
    const { store, good } = await claimed();
    const refused = () =>
      expect(store.startOver(mount, volume('U'), owner, server, layout)).rejects.toThrow(
        CardListError,
      );
    for (const main of [good, good.replace('"schema": 2', '"schema": 3'), null]) {
      await lists(main);
      const before = await bytes();
      await refused();
      expect(await bytes()).toEqual(before);
    }
    await lists('{ broken', good);
    await chmod(manifestPath(mount), 0o000);
    await refused();
    await chmod(manifestPath(mount), 0o644);
  });
});

it('a copy this computer cannot keep does not fail the card', async () => {
  await mkdir(join(base, 'userData'));
  await writeFile(backups, 'a file where the folder should be, as good as a full disk');
  const warnings: string[] = [];
  const store = new CardStore(backups, '0.0.1', undefined, (_level, m) => warnings.push(m));
  const { m } = await claimed(store);
  await store.save(mount, m);
  expect((await store.inspect(mount)).state).toBe('ok');
  expect(warnings).toHaveLength(2);
});
