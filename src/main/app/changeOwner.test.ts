import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CardView } from '@shared/ipc';
import { selectionKey, type CardManifest } from '@shared/schemas/manifest';
import { claimedCard, fakePick, fakeSource, fakeTrack } from '../../../test/unit-helpers';
import type { ContentSource } from '../sources/contentSource';
import { runSync } from '../sync/engine';
import { pickState } from '../sync/picks';
import { SyncController } from './syncController';

const tracks = (album: string) => [1, 2, 3].map((n) => fakeTrack(album, n));
const ALBUMS = Object.fromEntries(
  ['loaded', 'half', 'waiting', 'marked', 'gone'].map((id) => [id, tracks(id)]),
);
const MIX = tracks('mix');

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

/** Everything on the card but its list, by content. */
async function files(mount: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(mount, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name).slice(mount.length + 1);
    if (path.startsWith('.offline-syncer')) continue;
    out[path] = createHash('sha1')
      .update(await readFile(join(mount, path)))
      .digest('hex');
  }
  return out;
}

/** A card of one kid's with a pick in every state. */
async function cardWithEverything() {
  const first = fakeSource(ALBUMS, { mix: MIX });
  const c = await claimedCard(first);
  bases.push(c.base);
  const read = async () => (await c.store.read(c.mount))!.manifest;
  const load = async (source: ContentSource) => {
    const result = await runSync(await read(), { ...c.deps, source });
    expect(result.status).toBe('done');
    return result;
  };
  const picks = ['loaded', 'half', 'marked', 'gone'].map((id) => fakePick('MusicAlbum', id));
  await c.store.save(c.mount, c.picking(...picks, fakePick('Playlist', 'mix')));
  await load(first);
  const m = await read();
  const lost = m.files.find((f) => f.itemId === ALBUMS['half']![2]!.id)!;
  rmSync(join(c.mount, lost.path));
  await c.store.save(c.mount, {
    ...m,
    files: m.files.filter((f) => f !== lost),
    selections: [
      ...m.selections.map((s) => ({
        ...s,
        loaded: s.id === 'half' ? undefined : s.loaded,
        failedSongs: s.id === 'half' ? 1 : undefined,
        remove: s.id === 'marked' || undefined,
        unavailableSince: s.id === 'gone' ? '2026-12-01T00:00:00Z' : undefined,
      })),
      fakePick('MusicAlbum', 'waiting'),
    ],
    removeOther: ['Old stuff'],
  });

  const sync = new SyncController({
    cards: c.store,
    stagingRoot: c.deps.stagingRoot,
    push: () => undefined,
    log: () => undefined,
    player: () => ({ preset: 'innioasis-y2', bitrate: 320_000 }),
    toError: () => ({ code: 'internal', message: '' }),
  });
  const view = { volumeId: 'v', cardId: m.cardId, mountPoint: c.mount, sizeBytes: 32e9 };
  const give = (server: CardManifest['servers'][number] = FOLDER) =>
    sync.changeOwner(
      view as CardView,
      { profileId: 'p2', name: 'Ben', avatar: 'owl', color: '#00A86B' },
      server,
    );
  const pick = async (id: string) => (await read()).selections.find((s) => s.id === id)!;
  return { ...c, read, load, give, pick, sync, view: view as CardView };
}

const FOLDER = { source: 'folder', id: 's', name: 'Music' } as const;

/** The new kid sees only the first song of everything, and not the "gone" album. */
const LESS = fakeSource(
  {
    loaded: ALBUMS['loaded']!.slice(0, 1),
    half: ALBUMS['half']!,
    waiting: ALBUMS['waiting']!.slice(0, 1),
    marked: ALBUMS['marked']!.slice(0, 1),
    gone: ALBUMS['gone']!.slice(0, 1),
  },
  { mix: MIX.slice(0, 1) },
);

// Each of these loads a card twice or more.
describe('changing whose card it is', { timeout: 30_000 }, () => {
  it('writes the card list and nothing else', async () => {
    const c = await cardWithEverything();
    const before = await files(c.mount);
    const list = await c.read();
    await c.give();
    expect(await files(c.mount)).toEqual(before);
    const after = await c.read();
    expect(after.cardId).toBe(list.cardId);
    expect(after.owner).toEqual({ profileId: 'p2', name: 'Ben', avatar: 'owl', color: '#00A86B' });
    expect(after.files).toEqual(list.files);
    expect(after.playlists).toEqual(list.playlists);
    expect(after.removeOther).toBeUndefined();
    const marks = Object.fromEntries(
      after.selections.map((s) => [
        s.id,
        [s.keepSongs, s.remove, s.unavailableSince, s.failedSongs],
      ]),
    );
    const none = undefined;
    expect(marks).toEqual({
      loaded: [true, none, none, none],
      half: [true, none, none, none],
      marked: [true, none, none, none],
      gone: [true, none, none, none],
      mix: [true, none, none, none],
      waiting: [none, none, none, none],
    });
  });

  it('deletes and rewrites nothing at the next load, however little the new kid sees', async () => {
    const c = await cardWithEverything();
    const before = await files(c.mount);
    await c.give();
    const result = await c.load(LESS);
    expect(result).toMatchObject({ removed: 0 });
    const after = await files(c.mount);
    for (const [path, hash] of Object.entries(before))
      expect([path, after[path]]).toEqual([path, hash]);
    // Only what was missing arrived: the half pick's song and the waiting pick's.
    const added = Object.keys(after).filter((p) => !(p in before) && p.endsWith('.mp3'));
    expect(added.filter((p) => p.includes('/half/'))).toHaveLength(1);
    expect(added.filter((p) => p.includes('/waiting/'))).toHaveLength(1);
    expect(added).toHaveLength(2);
    // Extra songs don't leave anything looking unfinished.
    const m = await c.read();
    for (const s of m.selections) {
      const owned = m.files.filter((f) => f.ownedBy.includes(selectionKey(s))).length;
      expect([s.id, pickState(s, owned)]).toEqual([s.id, null]);
    }
    // And again: still nothing.
    await c.load(LESS);
    expect(await files(c.mount)).toEqual(after);
  });

  it('takes the songs off when the new kid takes the pick off', async () => {
    const c = await cardWithEverything();
    await c.give();
    await c.load(LESS);
    for (const [type, id] of [
      ['MusicAlbum', 'loaded'],
      ['Playlist', 'mix'],
    ] as const)
      await c.sync.setSelection(
        c.view,
        { source: 'folder', serverId: 's' },
        { type, id, name: id, on: false },
      );
    expect(await c.load(LESS)).toMatchObject({ removed: 6 });
    const left = Object.keys(await files(c.mount));
    expect(left.filter((p) => p.includes('/loaded/') || p.includes('/mix/'))).toEqual([]);
    expect(left.filter((p) => p.endsWith('.m3u'))).toEqual([]);
  });

  it("refuses a card that isn't the one it was asked about", async () => {
    const c = await cardWithEverything();
    const swapped = { ...c.view, cardId: '00000000-0000-4000-8000-000000000000' };
    const before: CardManifest = await c.read();
    await expect(
      c.sync.changeOwner(swapped, before.owner, { source: 'folder', id: 's', name: 'Music' }),
    ).rejects.toThrow();
    expect(await c.read()).toEqual(before);
  });
});

/** A kid on another server, which has never heard of anything on the card. */
const ELSEWHERE = { ...fakeSource({}), kind: 'jellyfin', serverId: 'j' } as ContentSource;

describe('giving a card to a kid on another source', { timeout: 30_000 }, () => {
  async function handOver() {
    const c = await cardWithEverything();
    // As the app tells it: only the new kid's own source is in use.
    c.sync.inUse = (s) => s.serverId === 'j';
    const before = await files(c.mount);
    await c.give({ source: 'jellyfin', id: 'j', name: 'Server' });
    const contents = () => c.sync.contents(c.view);
    const set = (type: 'MusicAlbum' | 'Playlist', id: string, on: boolean) =>
      c.sync.setSelection(
        c.view,
        { source: 'jellyfin', serverId: 'j' },
        { type, id, name: id, on },
      );
    return { ...c, before, contents, set };
  }

  it('changes and deletes nothing, now or at the next load', async () => {
    const c = await handOver();
    expect(await files(c.mount)).toEqual(c.before);
    expect(await c.load(ELSEWHERE)).toMatchObject({ added: 0, removed: 0, failed: [] });
    expect(await files(c.mount)).toEqual(c.before);
    expect((await c.read()).selections).toHaveLength(6);
  });

  it('shows the old picks as from other music, with nothing to load', async () => {
    const c = await handOver();
    for (const after of [false, true]) {
      if (after) await c.load(ELSEWHERE);
      const view = await c.contents();
      expect(view.selections.map((s) => [s.id, s.unused, s.pending, s.unavailable])).toEqual(
        ['loaded', 'half', 'marked', 'gone', 'mix', 'waiting'].map((id) => [id, true, null, false]),
      );
      expect(view).toMatchObject({ pendingChanges: 0, pendingAddBytes: 0, interrupted: false });
    }
  });

  it('takes the old picks off when asked, and only those', async () => {
    const c = await handOver();
    await c.set('MusicAlbum', 'loaded', false);
    await c.set('Playlist', 'mix', false);
    const view = await c.set('MusicAlbum', 'waiting', false);
    expect(view.pendingChanges).toBe(2);
    expect(view.selections.map((s) => s.id)).not.toContain('waiting');
    expect(await c.load(ELSEWHERE)).toMatchObject({ added: 0, removed: 6 });
    const gone = (p: string) => p.includes('/loaded/') || p.includes('/mix/') || p.endsWith('.m3u');
    expect(await files(c.mount)).toEqual(
      Object.fromEntries(Object.entries(c.before).filter(([p]) => !gone(p))),
    );
    expect((await c.contents()).pendingChanges).toBe(0);
  });
});
