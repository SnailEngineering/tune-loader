import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VolumeInfo } from '../devices/types';
import { CardStore, manifestPath } from './cardStore';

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
