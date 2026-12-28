import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import NodeID3 from 'node-id3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@shared/library';
import type { CardManifest } from '@shared/schemas/manifest';
import { COVER, claimedCard, fakePick, fakeSource, fakeTrack } from '../../../test/unit-helpers';
import { NetError } from '../net/errors';
import type { ContentSource } from '../sources/contentSource';
import { contentOf, pickState } from './picks';
import { CardLostError, recover, runSync, type SyncProgress } from './engine';

/** A card with no room left: creating this song fails. */
const full = vi.hoisted(() => ({ at: '' }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  const open: typeof real.open = async (path, ...rest) => {
    if (full.at && String(path).endsWith(full.at))
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    return real.open(path, ...rest);
  };
  return { ...real, default: { ...real, open }, open };
});

const ALBUMS = { alb: [1, 2, 3].map((n) => fakeTrack('alb', n)) };
const PATHS = [1, 2, 3].map((n) => `Music/Band/alb/0${n} - Song ${n}.mp3`);
const THEIRS = 'someone else wrote this';
const TONE = readFileSync(join(import.meta.dirname, '../../../test/fixtures/music/tone.mp3'));

const bases: string[] = [];
afterEach(async () => {
  full.at = '';
  for (const base of bases.splice(0)) await rm(base, { recursive: true, force: true });
});

async function card(source = fakeSource(ALBUMS)) {
  const c = await claimedCard(source);
  bases.push(c.base);
  const at = (rel: string) => join(c.mount, rel);
  const put = async (rel: string, text: string) => {
    await mkdir(dirname(at(rel)), { recursive: true });
    await writeFile(at(rel), text);
  };
  const read = (rel: string) => readFile(at(rel), 'utf8');
  /** Run `then` after each save of the journal or the list. */
  const onSave = (then: (m: CardManifest) => Promise<void>) => {
    const save = c.store.save.bind(c.store);
    c.store.save = async (mount, manifest) => {
      const saved = await save(mount, manifest);
      await then(saved);
      return saved;
    };
  };
  return { ...c, at, put, read, onSave, pick: c.picking(fakePick('MusicAlbum', 'alb')) };
}

describe('a song that fails', () => {
  it('is reported with why, for the screen', async () => {
    const source = fakeSource(ALBUMS);
    const fetch = source.fetchAudio.bind(source);
    source.fetchAudio = async (id, ...rest) => {
      if (id === ALBUMS.alb[1]!.id) throw new NetError('not-found', 'Download 404');
      return fetch(id, ...rest);
    };
    const c = await card(source);
    expect(await runSync(c.pick, c.deps)).toMatchObject({
      added: 2,
      failed: [{ title: 'Song 2', album: 'alb', code: 'not-found' }],
    });
  });
});

describe('an audiobook that gains a chapter in the middle', () => {
  const part = (n: number, name: string, stamp?: string) => ({
    ...fakeTrack('alb', n),
    name,
    stamp,
  });
  const NOW = [part(1, 'Gate', '0-10'), part(2, 'Night', '10-20'), part(3, 'Home', '20-30')];
  /** A card with the book as it was, and a source that has it as it is now. */
  const changed = async (stamps: (string | undefined)[]) => {
    const albums = { alb: [part(1, 'Gate', stamps[0]), part(2, 'Home', stamps[1])] };
    const source = fakeSource(albums);
    const c = await card(source);
    const load = async (from: CardManifest) => {
      const r = await runSync(from, c.deps);
      if (r.status === 'too-big') throw new Error('too big');
      return r;
    };
    const { manifest } = await load(c.pick);
    albums.alb = NOW;
    const titles = (m: CardManifest) =>
      m.files
        .toSorted((a, b) => a.path.localeCompare(b.path))
        .map((f) => NodeID3.read(c.at(f.path)).title);
    return { ...c, source, load, manifest, titles };
  };

  it('has the right chapter in every file after the next load', async () => {
    const c = await changed(['0-10', '10-30']);
    const second = await c.load(c.manifest);
    expect(second).toMatchObject({ status: 'done', added: 2, removed: 0, failed: [] });
    expect(c.titles(second.manifest)).toEqual(['Gate', 'Night', 'Home']);
    expect(await c.load(second.manifest)).toMatchObject({ added: 0, removed: 0 });
  });

  it('has them on a card from an older version too, also after a chapter failed', async () => {
    const c = await changed([undefined, undefined]);
    const fetch = c.source.fetchAudio.bind(c.source);
    c.source.fetchAudio = async (id, ...rest) => {
      if (id === NOW[1]!.id) throw new NetError('not-found', 'Download 404');
      return fetch(id, ...rest);
    };
    const second = await c.load(c.manifest);
    expect(second).toMatchObject({ added: 2, failed: [{ title: 'Night' }] });
    c.source.fetchAudio = fetch;
    const third = await c.load(second.manifest);
    expect(c.titles(third.manifest)).toEqual(['Gate', 'Night', 'Home']);
    expect(await c.load(third.manifest)).toMatchObject({ added: 0, removed: 0 });
  });

  it('leaves no half chapter behind if the book is taken off after a pull', async () => {
    const c = await changed(['0-10', '10-30']);
    let dead = false;
    c.onSave(async (m) => {
      if (dead || !m.inProgress?.created) return;
      dead = true;
      throw new Error('the app died');
    });
    await expect(c.load(c.manifest)).rejects.toThrow('the app died');
    const { manifest } = (await c.store.read(c.mount))!;
    const half = manifest.inProgress!.pending[0]!;
    await c.put(half, 'half a chapter');
    const selections = manifest.selections.map((s) => ({ ...s, remove: true as const }));
    const off = await c.load({ ...manifest, selections });
    expect(off.manifest.files).toEqual([]);
    expect(existsSync(c.at(half))).toBe(false);
  });
});

describe("files that aren't ours", () => {
  it('keeps one that appears at a song’s path mid-load, and loads the rest', async () => {
    const source = fakeSource(ALBUMS);
    const c = await card(source);
    const fetch = source.fetchAudio.bind(source);
    source.fetchAudio = async (...args) => {
      await c.put(PATHS[1]!, THEIRS);
      return fetch(...args);
    };
    const result = await runSync(c.pick, c.deps);
    expect(result).toMatchObject({
      status: 'done',
      added: 2,
      failed: [{ title: 'Song 2', reason: 'a file is in the way' }],
    });
    if (result.status === 'too-big') return;
    expect(await c.read(PATHS[1]!)).toBe(THEIRS);
    expect(result.manifest.files.map((f) => f.path)).toEqual([PATHS[0], PATHS[2]]);
    expect(result.manifest.inProgress).toBeNull();
  });

  it('keeps one that appears between the check and the write', async () => {
    const c = await card();
    let done = false;
    c.onSave(async (m) => {
      if (done || m.inProgress?.pending[0] !== PATHS[0]) return;
      done = true;
      await c.put(PATHS[0]!, THEIRS);
    });
    const result = await runSync(c.pick, c.deps);
    expect(result).toMatchObject({ status: 'done', added: 2 });
    expect(await c.read(PATHS[0]!)).toBe(THEIRS);
  });

  it('keeps a file standing where an album folder should go', async () => {
    const source = fakeSource(ALBUMS);
    const c = await card(source);
    const fetch = source.fetchAudio.bind(source);
    source.fetchAudio = async (...args) => {
      await c.put('Music/Band/alb', THEIRS);
      return fetch(...args);
    };
    const result = await runSync(c.pick, c.deps);
    expect(result).toMatchObject({ status: 'done', added: 0 });
    expect(await c.read('Music/Band/alb')).toBe(THEIRS);
  });

  it('journals a song as created only once its file exists', async () => {
    const c = await card();
    const seen: string[] = [];
    c.onSave(async (m) => {
      const { pending, created } = m.inProgress ?? {};
      if (!pending) return;
      const there = existsSync(c.at(pending[0]!));
      seen.push(`${PATHS.indexOf(pending[0]!)} ${created} ${there}`);
    });
    await runSync(c.pick, c.deps);
    expect(seen).toEqual([0, 1, 2].flatMap((i) => [`${i} false false`, `${i} true true`]));
  });

  it('survives dying after the journal entry, before our file', async () => {
    const c = await card();
    c.onSave(async (m) => {
      if (m.inProgress) throw new Error('the app died');
    });
    await expect(runSync(c.pick, c.deps)).rejects.toThrow('the app died');
    await c.put(PATHS[0]!, THEIRS);
    const { manifest } = (await c.store.read(c.mount))!;
    expect(manifest.inProgress?.pending[0]).toBe(PATHS[0]);
    const after = await recover(manifest, { ...c.deps, cards: c.store });
    expect(await c.read(PATHS[0]!)).toBe(THEIRS);
    expect(after.inProgress).toBeNull();
  });
});

describe('recovering an interrupted write', () => {
  const interrupted = async (created: boolean | undefined, text: string) => {
    const c = await card();
    await c.put(PATHS[0]!, text);
    await recover(
      {
        ...c.manifest,
        inProgress: {
          jobId: 'j',
          startedAt: c.manifest.updatedAt,
          pending: [PATHS[0]!],
          created,
        },
      },
      c.deps,
    );
    return stat(c.at(PATHS[0]!)).then(
      () => 'kept',
      () => 'removed',
    );
  };

  it('removes our half-written song', async () => {
    expect(await interrupted(true, 'half')).toBe('removed');
  });
  it('removes an empty file made just before the app died', async () => {
    expect(await interrupted(false, '')).toBe('removed');
  });
  it('leaves a file it never created', async () => {
    expect(await interrupted(false, THEIRS)).toBe('kept');
  });
  it('leaves a file that an older version’s journal names: it may not be ours', async () => {
    expect(await interrupted(undefined, THEIRS)).toBe('kept');
  });
});

describe('loading again', () => {
  it('writes over its own song when that has changed', async () => {
    const c = await card();
    const first = await runSync(c.pick, c.deps);
    if (first.status !== 'done') throw new Error(first.status);
    const good = await c.read(PATHS[0]!);
    await c.put(PATHS[0]!, 'cut off');
    const again = await runSync(first.manifest, c.deps);
    expect(again).toMatchObject({ status: 'done', added: 1, failed: [] });
    expect(await c.read(PATHS[0]!)).toBe(good);
  });
});

describe('songs without an album', () => {
  const loose = (id: string, artist: string, imageTag?: string): Track => ({
    ...fakeTrack(id, 1),
    albumId: '',
    album: '',
    artists: [artist],
    albumArtist: artist,
    imageTag,
  });
  const songs = [loose('a', 'Ann', 'tag'), loose('b', 'Bob')];

  it('load from a playlist, each under its artist, with its own cover', async () => {
    const source = fakeSource(ALBUMS, { mix: [...songs, ...ALBUMS.alb] });
    const covers: string[] = [];
    const released: string[] = [];
    const fetch = source.fetchCover.bind(source);
    source.fetchCover = async (id, ...rest) => {
      covers.push(id);
      return fetch(id, ...rest);
    };
    source.release = async (id) => void released.push(id);
    const c = await card(source);
    const result = await runSync(c.picking(fakePick('Playlist', 'mix')), c.deps);
    expect(result).toMatchObject({ status: 'done', added: 5, failed: [] });
    if (result.status !== 'done') return;
    expect(result.manifest.files.map((f) => [f.path, f.albumId])).toEqual([
      ['Music/Ann/Unknown Album/01 - Song 1.mp3', undefined],
      ['Music/Bob/Unknown Album/01 - Song 1.mp3', undefined],
      ...PATHS.map((p) => [p, 'alb']),
    ]);
    expect(covers.filter((id) => id !== 'alb')).toEqual(['a-1']);
    expect(released).toEqual(['alb']);
    for (const f of result.manifest.files) expect(await c.read(f.path)).not.toBe('');
  });

  it('stays put when loaded again', async () => {
    const c = await card(fakeSource({}, { mix: songs }));
    const first = await runSync(c.picking(fakePick('Playlist', 'mix')), c.deps);
    if (first.status !== 'done') throw new Error(first.status);
    const again = await runSync(first.manifest, c.deps);
    expect(again).toMatchObject({ status: 'done', added: 0, removed: 0, failed: [] });
  });
});

describe('how much of a pick is on the card', () => {
  const ids = ['alb-1', 'alb-2', 'alb-3'];
  const states = (m: CardManifest) =>
    m.selections.map((s) => [
      s.id,
      pickState(s, m.files.filter((f) => f.ownedBy.some((k) => k.endsWith(`:${s.id}`))).length),
      s.failedSongs,
    ]);
  const onCard = async (c: Awaited<ReturnType<typeof card>>) =>
    (await c.store.read(c.mount))!.manifest;
  const done = async (c: Awaited<ReturnType<typeof card>>, m: CardManifest) => {
    const result = await runSync(m, c.deps);
    if (result.status === 'too-big') throw new Error(result.status);
    return result;
  };

  it('says loaded after a clean load of every kind of pick', async () => {
    const source = fakeSource(ALBUMS, { mix: [ALBUMS.alb[1]!, fakeTrack('other', 1)], none: [] });
    const c = await card(source);
    const { manifest } = await done(
      c,
      c.picking(
        fakePick('MusicAlbum', 'alb'),
        fakePick('Playlist', 'mix'),
        fakePick('Playlist', 'none'),
      ),
    );
    expect(states(manifest)).toEqual([
      ['alb', null, undefined],
      ['mix', null, undefined],
      ['none', null, undefined],
    ]);
    expect(manifest.selections[0]).toMatchObject({
      content: contentOf(ids),
      loaded: contentOf(ids).hash,
    });
  });

  it('counts the songs that failed, until a load gets them', async () => {
    const source = fakeSource(ALBUMS);
    const fetch = source.fetchAudio.bind(source);
    source.fetchAudio = async (id, ...rest) => {
      if (id === 'alb-2') throw new Error('broken');
      return fetch(id, ...rest);
    };
    const c = await card(source);
    const first = await done(c, c.pick);
    expect(states(first.manifest)).toEqual([['alb', 'finish', 1]]);
    expect(first.manifest.selections[0]!.estimatedBytes).toBeGreaterThan(0);
    // A load stopped before its end doesn't forget what the last whole one found.
    const abort = new AbortController();
    abort.abort();
    const stopped = await runSync(first.manifest, {
      ...c.deps,
      signal: abort.signal,
      onProgress: undefined,
    });
    expect(stopped.status).toBe('cancelled');
    const again = new AbortController();
    const half = await runSync(first.manifest, {
      ...c.deps,
      signal: again.signal,
      onProgress: (p) => p.phase === 'downloading' && again.abort(),
    });
    expect(half.status).toBe('cancelled');
    expect(states(await onCard(c))).toEqual([['alb', 'finish', 1]]);
    source.fetchAudio = fetch;
    const second = await done(c, first.manifest);
    expect(states(second.manifest)).toEqual([['alb', null, undefined]]);
    expect(second.manifest.selections[0]!.estimatedBytes).toBeUndefined();
  });

  it('is unfinished after Stop, and finished by the next load', async () => {
    const c = await card();
    const abort = new AbortController();
    c.onSave(async (m) => {
      if (m.files.length === 1) abort.abort();
    });
    const result = await runSync(c.pick, { ...c.deps, signal: abort.signal });
    expect(result.status).toBe('cancelled');
    expect(states(await onCard(c))).toEqual([['alb', 'finish', undefined]]);
    const again = await done(c, await onCard(c));
    expect(states(again.manifest)).toEqual([['alb', null, undefined]]);
  });

  it('is unfinished when the card fills up', async () => {
    const c = await card();
    full.at = PATHS[1]!;
    const result = await done(c, c.pick);
    expect(result.status).toBe('card-full');
    expect(states(result.manifest)).toEqual([['alb', 'finish', undefined]]);
    full.at = '';
    expect(states((await done(c, result.manifest)).manifest)).toEqual([['alb', null, undefined]]);
  });

  it('is unfinished if the app dies part-way, even when it was loaded before', async () => {
    const c = await card();
    const first = await done(c, c.pick);
    await rm(c.at(PATHS[2]!));
    c.onSave(async () => {
      throw new Error('the app died');
    });
    await expect(runSync(first.manifest, c.deps)).rejects.toThrow('the app died');
    const m = await onCard(c);
    expect(m.selections[0]!.loaded).toBeUndefined();
    expect(pickState(m.selections[0]!, 3)).toBe('finish');
  });

  it('notices a playlist put in another order', async () => {
    const source = fakeSource({}, { mix: [...ALBUMS.alb] });
    const c = await card(source);
    const first = await done(c, c.picking(fakePick('Playlist', 'mix')));
    source.playlistEntries = async () =>
      [...ALBUMS.alb].reverse().map((track) => ({ entryId: track.id, track }));
    const second = await done(c, first.manifest);
    expect(second.added).toBe(0);
    const hash = (m: CardManifest) => m.selections[0]!.content!.hash;
    expect(hash(second.manifest)).not.toBe(hash(first.manifest));
    expect(states(second.manifest)).toEqual([['mix', null, undefined]]);
  });
});

describe('a playlist that has gone from the source', () => {
  it('keeps its file on the card until the pick is taken off', async () => {
    const source = fakeSource({}, { mix: ALBUMS.alb });
    const c = await card(source);
    const first = await runSync(c.picking(fakePick('Playlist', 'mix')), c.deps);
    if (first.status !== 'done') throw new Error(first.status);
    const text = await c.read('Playlists/mix.m3u');
    source.playlistEntries = async () => {
      throw new NetError('not-found', 'gone');
    };
    const gone = await runSync(first.manifest, c.deps);
    if (gone.status !== 'done') throw new Error(gone.status);
    expect(await c.read('Playlists/mix.m3u')).toBe(text);
    expect(gone.manifest.playlists).toEqual(first.manifest.playlists);
    expect(gone.removed).toBe(0);

    const removed = await runSync(
      { ...gone.manifest, selections: [{ ...gone.manifest.selections[0]!, remove: true }] },
      c.deps,
    );
    expect(removed).toMatchObject({ status: 'done', removed: 3 });
    expect(existsSync(c.at('Playlists/mix.m3u'))).toBe(false);
  });
});

describe('a book', () => {
  it('counts as loaded after a clean load, beside music from another source', async () => {
    const parts = [1, 2].map((n) => ({
      ...fakeTrack('tale', n),
      source: 'audiobookshelf' as const,
      serverId: 'shelf',
      book: true as const,
    }));
    const books = { ...fakeSource({ tale: parts }), kind: 'audiobookshelf', serverId: 'shelf' };
    const c = await card();
    const pick = { ...fakePick('MusicAlbum', 'tale'), source: books.kind, serverId: 'shelf' };
    const seen: SyncProgress[] = [];
    const result = await runSync(
      c.picking(fakePick('MusicAlbum', 'alb'), pick as CardManifest['selections'][number]),
      {
        ...c.deps,
        books: books as typeof c.deps.source,
        onProgress: (p) => seen.push({ ...p }),
      },
    );
    // The screen says "song" or "chapter" by these.
    const copied = seen.filter((p) => p.phase === 'copying');
    expect(new Set(copied.map((p) => p.what))).toEqual(new Set(['both']));
    expect(new Set(copied.map((p) => p.current?.book))).toEqual(new Set([true, false]));
    expect(result).toMatchObject({ status: 'done', added: 5, failed: [] });
    if (result.status !== 'done') return;
    expect(result.manifest.files.some((f) => f.path.startsWith('Audiobooks/'))).toBe(true);
    for (const s of result.manifest.selections) expect(pickState(s, 1)).toBeNull();
  });
});

describe('room still needed', () => {
  const left = async (c: Awaited<ReturnType<typeof card>>) =>
    (await c.store.read(c.mount))!.manifest.selections.map((s) => s.estimatedBytes);
  const whole = async () => {
    const c = await card();
    let first: number | undefined;
    c.onSave(async (m) => {
      first ??= m.selections[0]!.estimatedBytes;
    });
    await runSync(c.pick, c.deps);
    return first!;
  };

  it('goes down with each song, so a stopped load leaves only the rest', async () => {
    const all = await whole();
    const c = await card();
    const abort = new AbortController();
    c.onSave(async (m) => {
      if (m.files.length === 2) abort.abort();
    });
    await runSync(c.pick, { ...c.deps, signal: abort.signal });
    expect(await left(c)).toEqual([all / 3]);
  });

  it('is right after the app dies too', async () => {
    const all = await whole();
    const c = await card();
    c.onSave(async (m) => {
      if (m.files.length === 1) throw new Error('the app died');
    });
    await expect(runSync(c.pick, c.deps)).rejects.toThrow('the app died');
    expect(await left(c)).toEqual([(all / 3) * 2]);
  });
});

describe('a server that goes away', () => {
  const two = { alb: ALBUMS.alb, more: [1, 2].map((n) => fakeTrack('more', n)) };
  const setUp = async () => {
    const source = fakeSource(two);
    const c = await card(source);
    const pick = c.picking(fakePick('MusicAlbum', 'alb'), fakePick('MusicAlbum', 'more'));
    const fetch = source.fetchAudio.bind(source);
    const asked: string[] = [];
    const server = { up: false };
    source.fetchAudio = async (id, ...rest) => {
      asked.push(id);
      if (!server.up && id !== 'alb-1') throw new NetError('unreachable', 'gone');
      return fetch(id, ...rest);
    };
    return { ...c, source, pick, asked, server, deps: { ...c.deps, retryDelay: async () => {} } };
  };

  it('keeps what arrived, leaves the rest unfinished, and completes it next time', async () => {
    const c = await setUp();
    const result = await runSync(c.pick, c.deps);
    expect(result).toMatchObject({
      status: 'server-lost',
      added: 1,
      failed: [],
      error: { code: 'unreachable' },
    });
    if (result.status === 'too-big') return;
    expect(c.asked.filter((id) => id.startsWith('more'))).toEqual([]);
    expect(result.manifest.files.map((f) => f.itemId)).toEqual(['alb-1']);
    expect(result.manifest.selections.map((s) => [s.loaded, s.failedSongs])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
    c.server.up = true;
    expect(await runSync(result.manifest, c.deps)).toMatchObject({ status: 'done', added: 4 });
  });

  it('can be stopped while it is still being asked what to load', async () => {
    const c = await setUp();
    const stop = new AbortController();
    c.source.albumTracks = () => new Promise(() => stop.abort());
    const result = await runSync(c.pick, { ...c.deps, signal: stop.signal });
    expect(result).toMatchObject({ status: 'cancelled', added: 0 });
  });
});

describe('taking things off', () => {
  const albums = { alb: ALBUMS.alb, more: [1, 2].map((n) => fakeTrack('more', n)) };
  const M3U = 'Playlists/Mix.m3u';
  const ART = 'Music/Band/alb/folder.jpg';

  /** A card holding an album and a playlist of one of its songs and one of another's. */
  async function loaded(folderJpg = false) {
    const source = fakeSource(albums, { mix: [albums.alb[0]!, albums.more[0]!] });
    source.fetchCover = async () => new Response(new Uint8Array(COVER));
    const c = await card(source);
    const deps = { ...c.deps, preset: { ...c.deps.preset, folderJpg } };
    const first = await runSync(
      c.picking(
        fakePick('MusicAlbum', 'alb'),
        { ...fakePick('Playlist', 'mix'), name: 'Mix' },
        fakePick('MusicAlbum', 'more'),
      ),
      deps,
    );
    let asked = 0;
    const down = () => {
      for (const call of ['albumTracks', 'playlistEntries', 'fetchAudio', 'fetchCover'] as const)
        source[call] = async () => {
          asked++;
          throw new NetError('unreachable', 'gone');
        };
    };
    /** Mark these picks for taking off. */
    const off = (m: CardManifest, ...ids: string[]): CardManifest => ({
      ...m,
      selections: m.selections.map((s) => (ids.includes(s.id) ? { ...s, remove: true } : s)),
    });
    return { ...c, deps, manifest: first.manifest, down, off, asked: () => asked };
  }

  it('needs no server when nothing else is waiting', async () => {
    const c = await loaded(true);
    expect(existsSync(c.at(ART))).toBe(true);
    c.down();
    const result = await runSync(c.off(c.manifest, 'alb', 'mix'), c.deps);
    expect(result).toMatchObject({ status: 'done', added: 0, removed: 3 });
    expect(c.asked()).toBe(0);
    // Song 1 of the first album went with its last two owners; the other album is untouched.
    expect([...PATHS, ART, M3U].map((p) => existsSync(c.at(p)))).toEqual(new Array(5).fill(false));
    expect(result.manifest.files.map((f) => f.itemId)).toEqual(['more-1', 'more-2']);
    expect(result.manifest.selections.map((s) => s.id)).toEqual(['more']);
    expect([result.manifest.playlists, result.manifest.artwork]).toEqual([
      [],
      [expect.objectContaining({ path: 'Music/Band/more/folder.jpg' })],
    ]);
  });

  it('keeps songs another pick still has', async () => {
    const c = await loaded();
    c.down();
    const result = await runSync(c.off(c.manifest, 'alb'), c.deps);
    expect(result).toMatchObject({ status: 'done', removed: 2 });
    expect([...PATHS, M3U].map((p) => existsSync(c.at(p)))).toEqual([true, false, false, true]);
    expect(result.manifest.files.find((f) => f.itemId === 'alb-1')!.ownedBy).toEqual([
      'folder:s:Playlist:mix',
    ]);
  });

  it('leaves a file alone that is no longer the one we wrote', async () => {
    const c = await loaded();
    c.down();
    await c.put(PATHS[1]!, THEIRS);
    const result = await runSync(c.off(c.manifest, 'alb'), c.deps);
    expect(result).toMatchObject({ status: 'done', removed: 1 });
    expect(await c.read(PATHS[1]!)).toBe(THEIRS);
  });

  it('still happens when something is waiting and the server is down', async () => {
    const c = await loaded();
    c.down();
    const waiting = {
      ...c.off(c.manifest, 'alb', 'mix'),
      selections: [...c.off(c.manifest, 'alb', 'mix').selections, fakePick('MusicAlbum', 'new')],
    };
    const result = await runSync(waiting, c.deps);
    expect(result).toMatchObject({ status: 'server-lost', added: 0, removed: 3 });
    if (result.status === 'too-big') return;
    expect(result.manifest.selections.map((s) => [s.id, s.unavailableSince])).toEqual([
      ['more', undefined],
      ['new', undefined],
    ]);
    expect(result.manifest.files.map((f) => f.itemId)).toEqual(['more-1', 'more-2']);
  });

  it('keeps an unfinished pick as it is while the server is down', async () => {
    const c = await loaded();
    await rm(c.at(PATHS[2]!));
    c.down();
    const before = c.manifest;
    const result = await runSync(before, c.deps);
    expect(result).toMatchObject({ status: 'server-lost', added: 0, removed: 0 });
    expect(result.manifest.files).toEqual(before.files);
    expect(result.manifest.selections).toEqual(before.selections);
  });

  it('keeps everything when the server is down and nothing is waiting', async () => {
    const c = await loaded();
    c.down();
    const result = await runSync(c.manifest, c.deps);
    expect(result).toMatchObject({ status: 'done', added: 0, removed: 0 });
    expect(result.manifest.files).toEqual(c.manifest.files);
    expect([...PATHS, M3U].map((p) => existsSync(c.at(p)))).toEqual([true, true, true, true]);
  });

  it('reports what was taken off when the new pick does not fit', async () => {
    const c = await loaded();
    const huge = { ...fakeTrack('huge', 1), file: { container: 'mp3', sizeBytes: 2 ** 50 } };
    c.deps.source.albumTracks = async (id) =>
      id === 'huge' ? [huge] : albums[id as keyof typeof albums];
    const m = c.off(c.manifest, 'alb');
    const result = await runSync(
      { ...m, selections: [...m.selections, fakePick('MusicAlbum', 'huge')] },
      c.deps,
    );
    expect(result).toMatchObject({ status: 'too-big', removed: 2 });
  });

  /** An album on the card, then taken off with a new playlist of one of its songs waiting. */
  async function moved() {
    const source = fakeSource(albums, { new: [albums.alb[1]!] });
    const c = await card(source);
    const first = await runSync(c.picking(fakePick('MusicAlbum', 'alb')), c.deps);
    const asked: string[] = [];
    const fetch = source.fetchAudio.bind(source);
    source.fetchAudio = async (id, ...rest) => {
      asked.push(id);
      return fetch(id, ...rest);
    };
    const m = first.manifest;
    const to = (...more: ReturnType<typeof fakePick>[]) => ({
      ...m,
      selections: [...m.selections.map((s) => ({ ...s, remove: true })), ...more],
    });
    const next = to({ ...fakePick('Playlist', 'new'), name: 'Mix' });
    return { ...c, source, asked, to, next };
  }

  it('keeps a song that moves to a waiting pick, without fetching it again', async () => {
    const c = await moved();
    const before = await stat(c.at(PATHS[1]!));
    const result = await runSync(c.next, c.deps);
    expect(result).toMatchObject({ status: 'done', added: 0, removed: 2 });
    expect(c.asked).toEqual([]);
    expect((await stat(c.at(PATHS[1]!))).ino).toBe(before.ino);
    expect(result.manifest.files.map((f) => [f.itemId, f.ownedBy])).toEqual([
      ['alb-2', ['folder:s:Playlist:new']],
    ]);
    expect(await c.read(M3U)).toContain('02 - Song 2.mp3');
  });

  it('takes the song too when the server cannot say what is waiting', async () => {
    const c = await moved();
    c.source.playlistEntries = async () => {
      throw new NetError('unreachable', 'gone');
    };
    const result = await runSync(c.next, c.deps);
    expect(result).toMatchObject({ status: 'server-lost', removed: 3 });
    expect(PATHS.map((p) => existsSync(c.at(p)))).toEqual([false, false, false]);
  });

  it('keeps it when the waiting picks turn out not to fit', async () => {
    const c = await moved();
    const huge = { ...fakeTrack('huge', 1), file: { container: 'mp3', sizeBytes: 2 ** 50 } };
    c.source.albumTracks = async () => [huge];
    const next = { ...c.next };
    next.selections = [...next.selections, fakePick('MusicAlbum', 'huge')];
    const result = await runSync(next, c.deps);
    expect(result).toMatchObject({ status: 'too-big', removed: 2 });
    expect(PATHS.map((p) => existsSync(c.at(p)))).toEqual([false, true, false]);
    expect(result.manifest.files.map((f) => f.ownedBy)).toEqual([['folder:s:Playlist:new']]);
  });
});

describe('progress', () => {
  const tracks = [1, 2, 3].map((n) => fakeTrack('alb', n));
  async function watched(fetch?: ContentSource['fetchAudio']) {
    const source = fakeSource({ alb: tracks });
    if (fetch) source.fetchAudio = fetch;
    const c = await card(source);
    const seen: { fraction?: number; fetchedBytes?: number; filesDone: number }[] = [];
    const run = async (manifest: CardManifest) => {
      seen.length = 0;
      return runSync(manifest, { ...c.deps, onProgress: (p) => seen.push({ ...p }) });
    };
    return { ...c, seen, run };
  }
  const rising = (seen: { fraction?: number }[]) => {
    const all = seen.flatMap((p) => (p.fraction === undefined ? [] : [p.fraction]));
    expect(all).toEqual(all.toSorted((a, b) => a - b));
    return all;
  };

  it('counts fetching and copying, and ends at 1', async () => {
    const c = await watched();
    await c.run(c.picking(fakePick('MusicAlbum', 'alb')));
    const all = rising(c.seen);
    expect(all.at(-1)).toBe(1);
    // Fetched, with nothing on the card yet, is already some of the way.
    expect(c.seen.find((p) => (p.fraction ?? 0) > 0)).toMatchObject({ filesDone: 0 });
  });

  it('makes sense when songs only come off', async () => {
    const c = await watched();
    const loaded = await c.run(c.picking(fakePick('MusicAlbum', 'alb')));
    await c.run({
      ...loaded.manifest,
      selections: loaded.manifest.selections.map((s) => ({ ...s, remove: true })),
    });
    expect(rising(c.seen).at(-1)).toBe(1);
  });

  it('counts songs that fail, and stays short of the end when the server goes', async () => {
    const c = await watched(async (id) => {
      if (id === tracks[0]!.id) throw new NetError('forbidden', 'no');
      throw new NetError('unreachable', 'gone');
    });
    const result = await c.run(c.picking(fakePick('MusicAlbum', 'alb')));
    expect(result.status).toBe('server-lost');
    expect(rising(c.seen).at(-1)).toBeLessThan(1);
  });

  it('says how much of a big download has arrived, a few times a second at most', async () => {
    const c = await watched(async () => {
      const chunk = new Uint8Array(TONE.subarray(0, 100));
      const rest = new Uint8Array(TONE.subarray(100));
      let n = 0;
      return new Response(
        new ReadableStream({
          pull: (out) => {
            out.enqueue(n ? rest : chunk);
            if (n++) out.close();
          },
        }),
      );
    });
    await c.run(c.picking(fakePick('MusicAlbum', 'alb')));
    const told = c.seen.filter(
      (p, i) => p.fetchedBytes && p.fetchedBytes !== c.seen[i - 1]?.fetchedBytes,
    );
    // Six chunks arrive at once: only the first is worth saying.
    expect(told.map((p) => p.fetchedBytes)).toEqual([100]);
    expect(c.seen.at(-1)!.fetchedBytes).toBeUndefined();
  });
});

describe('reading new songs back', () => {
  /** What a bad card does: the sizes stay right, what is in there doesn't. */
  const spoil = async (abs: string) => {
    const { size } = await stat(abs);
    await writeFile(abs, Buffer.alloc(size, 0xff));
  };

  it('finds songs the card did not keep, takes them off, and loads them next time', async () => {
    const c = await card();
    const forget = vi.fn(async () => {
      await spoil(c.at(PATHS[1]!));
      return true;
    });
    const result = await runSync(c.pick, { ...c.deps, forget });
    expect(result).toMatchObject({
      status: 'card-bad',
      added: 2,
      failed: [{ title: 'Song 2', album: 'alb', code: 'damaged' }],
    });
    if (result.status === 'too-big') return;
    expect(existsSync(c.at(PATHS[1]!))).toBe(false);
    expect(result.manifest.files.map((f) => f.path)).toEqual([PATHS[0], PATHS[2]]);
    expect(result.manifest.selections[0]).toMatchObject({ failedSongs: 1 });

    const again = await runSync(result.manifest, { ...c.deps, forget: async () => true });
    expect(again).toMatchObject({ status: 'done', added: 1, failed: [] });
  });

  it('counts a song that vanished as lost, and does nothing to a good card', async () => {
    const gone = await card();
    const forget = async () => {
      await rm(gone.at(PATHS[0]!));
      return true;
    };
    expect(await runSync(gone.pick, { ...gone.deps, forget })).toMatchObject({
      status: 'card-bad',
      added: 2,
    });

    const good = await card();
    const fractions: number[] = [];
    const phases = new Set<string>();
    const result = await runSync(good.pick, {
      ...good.deps,
      forget: async () => true,
      onProgress: (p) => {
        phases.add(p.phase);
        if (p.fraction !== undefined) fractions.push(p.fraction);
      },
    });
    expect(result).toMatchObject({ status: 'done', added: 3, failed: [], notChecked: false });
    expect(phases).toContain('checking');
    expect(fractions.at(-1)).toBe(1);
    expect(fractions).toEqual(fractions.toSorted((a, b) => a - b));
  });

  it('says so when it could not check, and checks those songs at the next load', async () => {
    const c = await card();
    const unchecked = new Map<string, string>();
    const first = await runSync(c.pick, { ...c.deps, unchecked, forget: async () => false });
    expect(first).toMatchObject({ status: 'done', added: 3, notChecked: true });
    expect([...unchecked.keys()]).toEqual(PATHS);
    if (first.status === 'too-big') return;

    const forget = async () => {
      await spoil(c.at(PATHS[2]!));
      return true;
    };
    const next = await runSync(first.manifest, { ...c.deps, unchecked, forget });
    expect(next).toMatchObject({ status: 'card-bad', added: 0, failed: [{ code: 'damaged' }] });
    expect(unchecked.size).toBe(0);
  });

  it('counts a song that cannot be read as damaged, but not when the card is gone', async () => {
    const c = await card();
    const forget = async () => {
      await chmod(c.at(PATHS[1]!), 0);
      return true;
    };
    expect(await runSync(c.pick, { ...c.deps, forget })).toMatchObject({
      status: 'card-bad',
      added: 2,
      failed: [{ title: 'Song 2', code: 'damaged' }],
    });

    const pulled = await card();
    const unchecked = new Map<string, string>();
    const pull = async () => {
      await rm(pulled.mount, { recursive: true });
      return true;
    };
    await expect(
      runSync(pulled.pick, { ...pulled.deps, unchecked, forget: pull }),
    ).rejects.toBeInstanceOf(CardLostError);
    expect(unchecked.size).toBe(3);
  });

  it('is not needed when nothing new was written', async () => {
    const c = await card();
    const first = await runSync(c.pick, c.deps);
    if (first.status === 'too-big') return;
    const forget = vi.fn(async () => true);
    await runSync(first.manifest, { ...c.deps, forget });
    expect(forget).not.toHaveBeenCalled();
  });

  it('never deletes from another card that came back in its place', async () => {
    const c = await card();
    const forget = async () => {
      const path = c.at('.offline-syncer/manifest.json');
      const text = await readFile(path, 'utf8');
      const other = '11111111-1111-4111-8111-111111111111';
      await writeFile(path, text.replace(c.manifest.cardId, other));
      await spoil(c.at(PATHS[0]!));
      return true;
    };
    await expect(runSync(c.pick, { ...c.deps, forget })).rejects.toThrow('card lost');
    expect(existsSync(c.at(PATHS[0]!))).toBe(true);
  });
});
