import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardView, SyncOutcome } from '@shared/ipc';
import { selectionKey } from '@shared/schemas/manifest';
import { fakeSource, fakeTrack } from '../../../test/unit-helpers';
import { CardStore, CardSwappedError } from '../cards/cardStore';
import type { VolumeInfo } from '../devices/types';
import { SyncBusyError, SyncController, type SyncControllerDeps } from './syncController';

let base: string;
let mount: string;
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'picks-'));
  mount = join(base, 'CARD');
  mkdirSync(mount);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

async function setUp(deps: Partial<SyncControllerDeps> = {}) {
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
    ...deps,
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

describe('a card that errors during a load', () => {
  /** A load of one album whose every write to the card fails. */
  async function broken(deps: Partial<SyncControllerDeps>) {
    let ended: (o: SyncOutcome) => void = () => undefined;
    const s = await setUp({
      ...deps,
      push: (e) => {
        if (e.type === 'finished') ended(e.outcome);
      },
    });
    await s.tap('a');
    const save = vi
      .spyOn(s.cards, 'save')
      .mockRejectedValue(Object.assign(new Error('EIO'), { code: 'EIO' }));
    const source = fakeSource({ a: [fakeTrack('a', 1)] });
    const load = () =>
      new Promise<SyncOutcome>((resolve) => {
        ended = resolve;
        s.sync.start(s.card, source);
      });
    return { ...s, load, save };
  }

  it('says the card is failing, once, when the card is still there', async () => {
    const cardGone = vi.fn(async () => false);
    const c = await broken({ cardGone });
    expect(await c.load()).toEqual({ status: 'card-failing' });
    expect(c.sync.waitingFor()).toBeNull();
    expect(cardGone).toHaveBeenCalledWith('v');
    expect(c.save).toHaveBeenCalledTimes(1);
  });

  it('waits for a card that has gone, and gives up on one that keeps going', async () => {
    const c = await broken({ cardGone: async () => true });
    // The kid's load, then two resumes that copy nothing; the third gives up.
    for (let n = 0; n < 3; n++) {
      expect(await c.load()).toEqual({ status: 'card-lost' });
      expect(c.sync.waitingFor()).toBe(c.card.cardId);
    }
    expect(await c.load()).toEqual({ status: 'card-failing' });
    expect(c.sync.waitingFor()).toBeNull();
    // A load the kid starts is counted afresh.
    expect(await c.load()).toEqual({ status: 'card-lost' });
  });

  it('can be stopped while that is being decided', async () => {
    const c: Awaited<ReturnType<typeof broken>> = await broken({
      cardGone: () => new Promise(() => c.sync.cancel()),
    });
    expect(await c.load()).toMatchObject({ status: 'cancelled', added: 0 });
    expect(c.sync.waitingFor()).toBeNull();
  });
});

it('finishes a load when nobody can be told how it is going', async () => {
  const push = vi.fn(() => {
    throw new TypeError('Object has been destroyed');
  });
  const { sync, card, tap, cards } = await setUp({ push });
  await tap('a');
  sync.start(card, fakeSource({ a: [fakeTrack('a', 1)] }));
  await vi.waitFor(() => expect(sync.isRunning()).toBe(false));
  expect((await cards.read(mount))!.manifest.files).toHaveLength(1);
  expect(push).toHaveBeenLastCalledWith({
    type: 'finished',
    outcome: expect.objectContaining({ status: 'done', added: 1 }),
  });
});

describe('staying awake', () => {
  it.each(['done', 'error', 'cancelled', 'card-failing'])('ends with a load: %s', async (end) => {
    let ended: (o: SyncOutcome) => void = () => undefined;
    const release = vi.fn();
    const keepAwake = vi.fn(() => release);
    const { sync, card, tap, cards } = await setUp({
      keepAwake,
      cardGone: async () => false,
      push: (e) => {
        if (e.type === 'finished') ended(e.outcome);
      },
    });
    await tap('a');
    const source = fakeSource({ a: [fakeTrack('a', 1)] });
    if (end === 'error') source.albumTracks = () => Promise.reject(new Error('a bug'));
    if (end === 'card-failing')
      vi.spyOn(cards, 'save').mockRejectedValue(Object.assign(new Error(), { code: 'EIO' }));
    const outcome = new Promise<SyncOutcome>((resolve) => (ended = resolve));
    sync.start(card, source);
    const stopped = sync.stopped();
    if (end === 'cancelled') sync.cancel();
    expect((await outcome).status).toBe(end);
    await stopped;
    expect([keepAwake.mock.calls.length, release.mock.calls.length]).toEqual([1, 1]);
    expect(sync.isRunning()).toBe(false);
  });
});
