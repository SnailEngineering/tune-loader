import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VolumeInfo } from '../devices/types';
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
    await rm(join(mount, '.offline-syncer'), { recursive: true });
    expect(await store.read(mount)).toBeNull();
    expect((await store.findBackupFor(volume('UUID-9')))?.cardId).toBe(m.cardId);
    expect(await store.findBackupFor(volume('OTHER'))).toBeNull();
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
