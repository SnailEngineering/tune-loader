import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardView, SyncOutcome, SyncProgressView } from '@shared/ipc';
import { selectionKey } from '@shared/schemas/manifest';
import { fakeSource, fakeTrack } from '../../../test/unit-helpers';
import { CardListError, CardStore, CardSwappedError } from '../cards/cardStore';
import type { VolumeInfo } from '../devices/types';
import {
  CardFullError,
  SyncBusyError,
  SyncController,
  type SyncControllerDeps,
} from './syncController';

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

describe('the room left', () => {
  async function smallCard() {
    const s = await setUp();
    // Free space is capped at the card's size, so this is the same on any computer: 250 kB
    // beyond the margin, which is one song's worth of picking.
    const card = { ...s.card, sizeBytes: 64 * 1024 * 1024 + 250_000 };
    const source = fakeSource({ a: [fakeTrack('a', 1)], b: [fakeTrack('b', 1)] });
    const pick = (id: string, on = true) =>
      s.sync.setSelection(
        card,
        { source: 'folder', serverId: 's' },
        { type: 'MusicAlbum', id, name: id, on },
        source,
      );
    return { ...s, card, pick };
  }

  it('is what is free less what is waiting, and a pick past it is refused', async () => {
    const { sync, card, pick } = await smallCard();
    expect((await sync.contents(card)).roomBytes).toBe(250_000);
    const one = await pick('a');
    expect(one.pendingAddBytes).toBeGreaterThan(125_000);
    expect(one.roomBytes).toBe(250_000 - one.pendingAddBytes);
    await expect(pick('b')).rejects.toThrow(CardFullError);
    expect((await sync.contents(card)).selections.map((s) => s.id)).toEqual(['a']);
    await pick('a', false);
    expect((await pick('b')).selections.map((s) => s.id)).toEqual(['b']);
  });

  it('counts other stuff that is coming off', async () => {
    mkdirSync(join(mount, 'Theirs'));
    writeFileSync(join(mount, 'Theirs/x.bin'), Buffer.alloc(200_000));
    const { sync, card, pick } = await smallCard();
    const before = (await pick('a')).roomBytes;
    await expect(pick('b')).rejects.toThrow(CardFullError);
    const [item] = await sync.otherStuff(card);
    await sync.setOtherRemoval(card, item!.id, true);
    expect((await sync.contents(card)).roomBytes).toBe(before + item!.bytes);
    expect((await pick('b')).selections.map((s) => s.id)).toEqual(['a', 'b']);
  });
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

  it('tries a card that is still there once more, then says it is failing', async () => {
    const cardGone = vi.fn(async () => false);
    const c = await broken({ cardGone });
    expect(await c.load()).toEqual({ status: 'card-failing' });
    expect(c.sync.waitingFor()).toBeNull();
    expect(cardGone).toHaveBeenCalledWith('v', mount);
    expect(c.save).toHaveBeenCalledTimes(2);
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
  // Longer than the default second: the whole suite runs alongside.
  await vi.waitFor(() => expect(sync.isRunning()).toBe(false), { timeout: 10_000 });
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

describe('a card nudged loose and back', () => {
  /** A load of `songs` songs where writing down the songs in `breaks` fails, once each. */
  async function loose(songs: number, breaks: number[], then?: () => void) {
    let ended: (o: SyncOutcome) => void = () => undefined;
    const statuses: string[] = [];
    const s = await setUp({
      cardGone: async () => false,
      push: (e) => {
        if (e.type !== 'finished') return;
        statuses.push(e.outcome.status);
        ended(e.outcome);
      },
    });
    await s.tap('a');
    const save = s.cards.save.bind(s.cards);
    const left = [...breaks];
    vi.spyOn(s.cards, 'save').mockImplementation(async (at, m) => {
      if (m.files.length === left[0]) {
        left.shift();
        then?.();
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
      }
      return save(at, m);
    });
    const tracks = Array.from({ length: songs }, (_, n) => fakeTrack('a', n + 1));
    const load = async () => {
      const outcome = new Promise<SyncOutcome>((resolve) => (ended = resolve));
      s.sync.start(s.card, fakeSource({ a: tracks }));
      return outcome;
    };
    return { ...s, load, statuses, left };
  }

  it('carries on by itself, and nobody is told the card is failing', async () => {
    const c = await loose(3, [2]);
    expect(await c.load()).toMatchObject({ status: 'done', added: 3 });
    expect(c.statuses).toEqual(['done']);
  });

  it('gets another go each time songs were added', async () => {
    const c = await loose(4, [2, 3]);
    expect(await c.load()).toMatchObject({ status: 'done', added: 4 });
  });

  it('does not go round for ever', async () => {
    const c = await loose(8, [2, 3, 4, 5, 6, 7]);
    expect(await c.load()).toEqual({ status: 'card-failing' });
    // The load and three more goes.
    expect(c.left).toEqual([6, 7]);
  });

  it('can be stopped during the next go', async () => {
    let failures = 0;
    const c: Awaited<ReturnType<typeof loose>> = await loose(4, [2, 3], () => {
      if (++failures === 2) c.sync.cancel();
    });
    expect(await c.load()).toMatchObject({ status: 'cancelled', added: 2 });
  });
});

describe('progress of a load that carries on', () => {
  /** A load of 4 songs where the card errors after the second, once. */
  async function broken(gone: boolean) {
    let ended: () => void = () => undefined;
    const seen: SyncProgressView[] = [];
    const s = await setUp({
      cardGone: async () => gone,
      push: (e) => (e.type === 'progress' ? seen.push({ ...e.progress }) : ended()),
    });
    await s.tap('a');
    const save = s.cards.save.bind(s.cards);
    let left = 1;
    vi.spyOn(s.cards, 'save').mockImplementation(async (at, m) => {
      if (m.files.length === 3 && left-- > 0)
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return save(at, m);
    });
    const tracks = [1, 2, 3, 4].map((n) => fakeTrack('a', n));
    const load = () => {
      const over = new Promise<void>((resolve) => (ended = resolve));
      s.sync.start(s.card, fakeSource({ a: tracks }));
      return over;
    };
    return { ...s, load, seen };
  }

  const onlyForward = (seen: SyncProgressView[]) => {
    for (const [i, p] of seen.slice(1).entries()) {
      expect(p.filesDone).toBeGreaterThanOrEqual(seen[i]!.filesDone);
      expect(p.fraction ?? 0).toBeGreaterThanOrEqual(seen[i]!.fraction ?? 0);
    }
    expect(seen.at(-1)).toMatchObject({ filesDone: 4, filesTotal: 4, fraction: 1 });
  };

  it('never goes backwards after a nudge', async () => {
    const c = await broken(false);
    await c.load();
    onlyForward(c.seen);
  });

  it('carries on from the same place when the card comes back', async () => {
    const c = await broken(true);
    await c.load();
    const before = c.seen.at(-1)!;
    expect(before.filesDone).toBeGreaterThan(0);
    const load = c.load();
    expect(c.sync.status().progress).toMatchObject({
      phase: 'preparing',
      filesDone: before.filesDone,
      fraction: before.fraction,
    });
    await load;
    onlyForward(c.seen);
  });
});

describe('what is worth loading before the card comes out', () => {
  it('is not a song that failed already', async () => {
    const { sync, card, tap, cards } = await setUp();
    expect((await sync.contents(card)).worthLoading).toBeNull();
    await tap('a');
    expect((await sync.contents(card)).worthLoading).toBe('additions');

    const failed = async (content: { hash: string; songs: number } | undefined) => {
      const m = (await cards.read(mount))!.manifest;
      return { ...m, selections: m.selections.map((s) => ({ ...s, content, failedSongs: 1 })) };
    };
    const listed = { hash: 'x', songs: 1 };
    const after = await sync.contents(card, await failed(listed));
    expect(after).toMatchObject({ pendingChanges: 1, worthLoading: null });
  });
});

it('says what kind of change is waiting', async () => {
  const { sync, card, tap, cards } = await setUp();
  await tap('a');
  const m = (await cards.read(mount))!.manifest;
  const kind = async (changes: Partial<(typeof m.selections)[number]>[], other: string[] = []) => {
    const selections = changes.map((c, n) => ({ ...m.selections[0]!, id: `p${n}`, ...c }));
    return (await sync.contents(card, { ...m, selections, removeOther: other })).worthLoading;
  };
  const changed = { content: { hash: 'new', songs: 2 }, loaded: 'old' };
  expect(await kind([{ remove: true }])).toBe('removals');
  expect(await kind([], ['Music/Theirs'])).toBe('removals');
  expect(await kind([{}])).toBe('additions');
  expect(await kind([{}, { remove: true }])).toBe('both');
  expect(await kind([{}], ['Music/Theirs'])).toBe('both');
  // A pick that changed may gain songs, lose them, or both.
  expect(await kind([changed])).toBe('both');
});

describe('a card in trouble before its first song', () => {
  /** A card with one album picked and one thing of somebody else's marked to come off. */
  async function waiting(deps: Partial<SyncControllerDeps> = {}) {
    const s = await setUp({ cardGone: async () => !existsSync(mount), ...deps });
    let ended: (o: SyncOutcome) => void = () => undefined;
    s.sync.onFinished((o) => ended(o));
    await s.tap('a');
    mkdirSync(join(mount, 'Theirs'));
    writeFileSync(join(mount, 'Theirs/x.bin'), 'x');
    const [item] = await s.sync.otherStuff(s.card);
    await s.sync.setOtherRemoval(s.card, item!.id, true);
    const source = fakeSource({ a: [fakeTrack('a', 1)] });
    const load = () => {
      const outcome = new Promise<SyncOutcome>((resolve) => (ended = resolve));
      s.sync.start(s.card, source);
      return outcome;
    };
    const pocket = join(base, 'pocket');
    return {
      ...s,
      source,
      load,
      pull: () => renameSync(mount, pocket),
      putBack: () => renameSync(pocket, mount),
    };
  }

  it('waits for one pulled out before its list was read', async () => {
    const c = await waiting();
    const read = vi.spyOn(c.cards, 'read').mockImplementationOnce(async () => {
      c.pull();
      return null; // what a list that isn't there reads as
    });
    expect(await c.load()).toEqual({ status: 'card-lost' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(c.sync.waitingFor()).toBe(c.card.cardId);
    c.putBack();
    expect(await c.load()).toMatchObject({ status: 'done', added: 1, removed: 1 });
  });

  it('waits for one pulled out while other stuff comes off, and still counts that', async () => {
    const c = await waiting();
    const save = c.cards.save.bind(c.cards);
    vi.spyOn(c.cards, 'save').mockImplementationOnce(async (at, m) => {
      c.pull();
      return save(at, m);
    });
    expect(await c.load()).toEqual({ status: 'card-lost' });
    c.putBack();
    expect(await c.load()).toMatchObject({ status: 'done', added: 1, removed: 1 });
    expect(existsSync(join(mount, 'Theirs'))).toBe(false);
  });

  it('keeps what is still to come off when it is only out for a moment', async () => {
    const c: Awaited<ReturnType<typeof waiting>> = await waiting({
      log: (_level, message) => {
        if (message.includes('other stuff: removed')) c.pull();
      },
    });
    writeFileSync(join(mount, 'Theirs/y.bin'), 'y');
    const [item] = await c.sync.otherStuff(c.card);
    await c.sync.setOtherRemoval(c.card, item!.id, true);
    const save = c.cards.save.bind(c.cards);
    const saved = vi.spyOn(c.cards, 'save').mockImplementation(async (at, m) => {
      if (!existsSync(mount)) c.putBack();
      return save(at, m);
    });
    expect(await c.load()).toEqual({ status: 'card-lost' });
    expect(saved).not.toHaveBeenCalled();
    c.putBack();
    const { removeOther } = (await c.cards.read(mount))!.manifest;
    expect(removeOther).toEqual(['Theirs']);
    expect(existsSync(join(mount, 'Theirs/y.bin'))).toBe(true);
  });

  it('does not load another card that is in its place', async () => {
    const c = await waiting();
    const { manifest } = (await c.cards.read(mount))!;
    const other = { ...manifest, cardId: '00000000-0000-4000-8000-000000000000' };
    vi.spyOn(c.cards, 'read').mockResolvedValueOnce({ manifest: other, from: 'primary' });
    expect(await c.load()).toEqual({ status: 'card-lost' });
    expect(existsSync(join(mount, 'Theirs/x.bin'))).toBe(true);
  });

  it('says a card that is there but cannot be read is failing', async () => {
    const c = await waiting();
    vi.spyOn(c.cards, 'read').mockRejectedValue(new CardListError('unreadable'));
    expect(await c.load()).toEqual({ status: 'card-failing' });
  });

  it('can be stopped while looking for the card', async () => {
    const c: Awaited<ReturnType<typeof waiting>> = await waiting({
      cardGone: () => new Promise(() => c.sync.cancel()),
    });
    vi.spyOn(c.cards, 'read').mockResolvedValueOnce(null);
    expect(await c.load()).toMatchObject({ status: 'cancelled', added: 0, removed: 0 });
  });

  it('is not blamed for something else, and what came off is still told', async () => {
    const c = await waiting();
    c.source.albumTracks = () => Promise.reject(new Error('a bug'));
    expect(await c.load()).toMatchObject({ status: 'error', removed: 1 });
    expect(c.sync.waitingFor()).toBeNull();
  });
});

it('counts what was loaded before the card came out when it is stopped after', async () => {
  let ended: (o: SyncOutcome) => void = () => undefined;
  const { sync, card, tap, cards } = await setUp();
  sync.onFinished((o) => ended(o));
  await tap('a');
  const save = cards.save.bind(cards);
  let left = 1;
  vi.spyOn(cards, 'save').mockImplementation(async (at, m) => {
    if (m.files.length === 2 && left-- > 0) throw Object.assign(new Error('EIO'), { code: 'EIO' });
    return save(at, m);
  });
  const source = fakeSource({ a: [1, 2, 3].map((n) => fakeTrack('a', n)) });
  const load = () => {
    const outcome = new Promise<SyncOutcome>((resolve) => (ended = resolve));
    sync.start(card, source);
    return outcome;
  };
  expect(await load()).toEqual({ status: 'card-lost' });
  const second = load();
  sync.cancel();
  expect(await second).toMatchObject({ status: 'cancelled', added: 1 });
});

it('counts songs even when the error does not say that the card went', async () => {
  let ended: (o: SyncOutcome) => void = () => undefined;
  const { sync, card, tap, cards } = await setUp({ cardGone: async () => true });
  sync.onFinished((o) => ended(o));
  await tap('a');
  const save = cards.save.bind(cards);
  let left = 1;
  vi.spyOn(cards, 'save').mockImplementation(async (at, m) => {
    // As the second song is written: what Windows may say of a drive that was pulled out.
    if (m.files.length === 1 && m.inProgress?.created && left-- > 0)
      throw Object.assign(new Error('UNKNOWN'), { code: 'UNKNOWN' });
    return save(at, m);
  });
  const source = fakeSource({ a: [1, 2, 3].map((n) => fakeTrack('a', n)) });
  const load = () => {
    const outcome = new Promise<SyncOutcome>((resolve) => (ended = resolve));
    sync.start(card, source);
    return outcome;
  };
  expect(await load()).toEqual({ status: 'card-lost' });
  const second = load();
  sync.cancel();
  expect(await second).toMatchObject({ status: 'cancelled', added: 1 });
});

describe('how a load ended', () => {
  async function ended(stop = false) {
    const { sync, card, tap } = await setUp();
    await tap('a');
    sync.start(card, fakeSource({ a: [fakeTrack('a', 1)] }));
    if (stop) sync.cancel();
    await sync.stopped();
    return { sync, card };
  }

  it('is remembered until a window has shown it', async () => {
    const { sync, card } = await ended();
    expect(sync.lastLoad()).toMatchObject({ missedOn: card.cardId, outcome: { status: 'done' } });
    sync.sawLast();
    expect(sync.lastLoad()!.missedOn).toBeUndefined();
    expect(sync.lastLoad()!.outcome.status).toBe('done');
  });

  it('is no news to whoever stopped it', async () => {
    const last = (await ended(true)).sync.lastLoad()!;
    expect(last).toMatchObject({ outcome: { status: 'cancelled' } });
    expect(last.missedOn).toBeUndefined();
  });
});

it('ends a load properly even if someone told of it fails', async () => {
  const push = vi.fn();
  const { sync, card, tap } = await setUp({ push });
  sync.onFinished(() => {
    throw new Error('no');
  });
  await tap('a');
  sync.start(card, fakeSource({ a: [fakeTrack('a', 1)] }));
  await sync.stopped();
  expect(push).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'finished' }));
});
