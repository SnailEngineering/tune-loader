import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CardView } from '@shared/ipc';
import { selectionKey } from '@shared/schemas/manifest';
import { fakeTrack } from '../../../test/unit-helpers';
import { CardStore, CardSwappedError } from '../cards/cardStore';
import type { VolumeInfo } from '../devices/types';
import { SyncBusyError, SyncController } from './syncController';

let base: string;
let mount: string;
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'picks-'));
  mount = join(base, 'CARD');
  mkdirSync(mount);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

async function setUp() {
  const cards = new CardStore(join(base, 'backups'), '0.0.1');
  const manifest = await cards.claim(
    mount,
    { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
    { profileId: 'p', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
    { source: 'folder', id: 's', name: 'music' },
    { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
  );
  const sync = new SyncController({
    cards,
    stagingRoot: join(base, 'staging'),
    push: () => undefined,
    log: () => undefined,
    player: () => ({ preset: 'innioasis-y2', bitrate: 320_000 }),
    toError: () => ({ code: 'internal', message: '' }),
  });
  const card = {
    volumeId: 'v',
    mountPoint: mount,
    sizeBytes: 32e9,
    cardId: manifest.cardId,
  } as CardView;
  const from = { source: 'folder' as const, serverId: 's' };
  const tap = (id: string, on = true) =>
    sync.setSelection(card, from, { type: 'MusicAlbum', id, name: id, on });
  const checked = (id: string) =>
    new Map([[selectionKey({ ...from, type: 'MusicAlbum', id }), { tracks: [fakeTrack(id, 1)] }]]);
  return { cards, sync, card, tap, checked, list: join(mount, '.offline-syncer/manifest.json') };
}

it('writes what a check finds, and only when that is news', async () => {
  const { sync, card, tap, checked, list } = await setUp();
  await tap('a');
  const after = await sync.updatePicks(card, checked('a'));
  expect(after.selections[0]).toMatchObject({ pending: 'add', songs: 1 });
  expect(after.pendingAddBytes).toBeGreaterThan(0);
  const text = readFileSync(list, 'utf8');
  await sync.updatePicks(card, checked('a'));
  await sync.updatePicks(card, checked('not-picked'));
  expect(readFileSync(list, 'utf8')).toBe(text);
});

it('does not bring back a pick taken off while the source was being asked', async () => {
  const { sync, card, tap, checked } = await setUp();
  await tap('a');
  const [, contents] = await Promise.all([tap('a', false), sync.updatePicks(card, checked('a'))]);
  expect(contents.selections).toEqual([]);
});

it('leaves a card alone while it loads, or when it is another one', async () => {
  const { sync, card, tap, checked, list } = await setUp();
  await tap('a');
  const text = readFileSync(list, 'utf8');
  await expect(sync.updatePicks({ ...card, cardId: 'other' }, checked('a'))).rejects.toThrow(
    CardSwappedError,
  );
  const running = vi.spyOn(sync, 'isRunning').mockReturnValue(true);
  await expect(sync.updatePicks(card, checked('a'))).rejects.toThrow(SyncBusyError);
  running.mockRestore();
  expect(readFileSync(list, 'utf8')).toBe(text);
});

it('quick taps all count', async () => {
  const cards = new CardStore(join(base, 'backups'), '0.0.1');
  await cards.claim(
    mount,
    { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
    { profileId: 'p', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
    { source: 'folder', id: 's', name: 'music' },
    { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
  );
  const sync = new SyncController({
    cards,
    stagingRoot: join(base, 'staging'),
    push: () => undefined,
    log: () => undefined,
    player: () => ({ preset: 'innioasis-y2', bitrate: 320_000 }),
    toError: () => ({ code: 'internal', message: '' }),
  });
  const card = { volumeId: 'v', mountPoint: mount, sizeBytes: 32e9 } as CardView;
  const from = { source: 'folder' as const, serverId: 's' };
  const tap = (id: string, on = true) =>
    sync.setSelection(card, from, { type: 'MusicAlbum', id, name: id, on });
  await Promise.all([tap('a'), tap('b'), tap('c'), tap('b', false), tap('d')]);
  const { selections } = await sync.contents(card);
  expect(selections.map((s) => s.id)).toEqual(['a', 'c', 'd']);
});
