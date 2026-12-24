import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import type { CardManifest } from '@shared/schemas/manifest';
import { claimedCard, fakePick, fakeSource, fakeTrack } from '../../../test/unit-helpers';
import { recover, runSync } from './engine';

const ALBUMS = { alb: [1, 2, 3].map((n) => fakeTrack('alb', n)) };
const PATHS = [1, 2, 3].map((n) => `Music/Band/alb/0${n} - Song ${n}.mp3`);
const THEIRS = 'someone else wrote this';

const bases: string[] = [];
afterEach(async () => {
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
