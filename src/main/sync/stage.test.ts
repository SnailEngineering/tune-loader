import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FIXTURES, fakeSource, fakeTrack } from '../../../test/unit-helpers';
import { NetError } from '../net/errors';
import type { ContentSource } from '../sources/contentSource';
import type { PlannedAdd } from './planner';
import { PRESETS } from './presets';
import { stageAlbum } from './stage';

const base = mkdtempSync(join(tmpdir(), 'tl-stage-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const mp3 = readFileSync(join(FIXTURES, 'tone.mp3'));

const add = (n: number, transcode = false): PlannedAdd => ({
  path: `Music/X/A/${n}.mp3`,
  track: fakeTrack('a', n),
  ownedBy: [],
  output: { transcode, codec: 'mp3', ext: 'mp3', bitrate: 320_000 },
  estimatedBytes: mp3.length,
  readd: false,
});

/** A source whose n-th answer for a song is `answer(songId, n)`. */
function source(answer: (id: string, n: number) => Response) {
  const tries: Record<string, number> = {};
  const s: ContentSource = {
    ...fakeSource({}),
    fetchCover: () => Promise.reject(new NetError('not-found', 'no cover')),
    fetchAudio: async (id) => answer(id, (tries[id] = (tries[id] ?? 0) + 1)),
  };
  return { s, tries };
}

const dropped = () =>
  new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }));

let job = 0;
const stage = (s: ContentSource, adds: PlannedAdd[]) =>
  stageAlbum(s, adds, {
    dir: join(base, `job-${++job}`),
    preset: PRESETS['innioasis-y2']!,
    delay: async () => {},
  });

describe('stageAlbum with a bad server', () => {
  it('tries again when the connection drops half way', async () => {
    const { s, tries } = source((_id, n) => (n === 1 ? dropped() : new Response(mp3)));
    const [song] = (await stage(s, [add(1)])).staged;
    expect(song!.file).not.toBeNull();
    expect(Object.values(tries)).toEqual([2]);
  });

  const down = (code: 'timeout' | 'unreachable' | 'unauthorized') => () => {
    throw new NetError(code, code);
  };

  it.each([
    ['timeout', 2],
    ['unreachable', 4],
    ['unauthorized', 1],
  ] as const)('stops asking for songs after a %s', async (code, asked) => {
    const { s, tries } = source(down(code));
    const got = await stage(s, [add(1), add(2), add(3), add(4), add(5)]);
    expect(got.staged).toEqual([]);
    expect(got.lost?.code).toBe(code);
    // Two songs are fetched at a time; no more are started.
    expect(Object.values(tries)).toEqual([asked, asked]);
  });

  it('keeps what did arrive, and still fails a song that alone is broken', async () => {
    const { s } = source((id) => {
      if (id === 'a-1') return new Response(mp3);
      throw new NetError(id === 'a-2' ? 'not-found' : 'unreachable', id);
    });
    const got = await stage(s, [add(1), add(2), add(3)]);
    expect(got.staged.map((t) => [t.add.track.id, t.file !== null])).toEqual([
      ['a-1', true],
      ['a-2', false],
    ]);
    expect(got.lost?.code).toBe('unreachable');
  });

  it('stops at once, even while the source has not answered', async () => {
    const stop = new AbortController();
    const s: ContentSource = { ...source(down('timeout')).s };
    s.fetchAudio = () => new Promise(() => stop.abort());
    await expect(
      stageAlbum(s, [add(1)], {
        dir: join(base, 'stopped'),
        preset: PRESETS['innioasis-y2']!,
        signal: stop.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('a song whose stated length is wrong', () => {
  const wrong = (n: number, transcode: boolean, sizeBytes: number): PlannedAdd => {
    const a = add(n, transcode);
    return {
      ...a,
      track: { ...a.track, durationMs: 60_000, file: { ...a.track.file, sizeBytes } },
    };
  };

  it('is accepted when the original arrives whole', async () => {
    const { s, tries } = source(() => new Response(mp3));
    const [song] = (await stage(s, [wrong(1, false, mp3.length)])).staged;
    expect(song!.file).not.toBeNull();
    expect(Object.values(tries)).toEqual([1]);
  });

  it('is judged by its length when the stated size is out of date', async () => {
    const { s } = source(() => new Response(mp3));
    const off = wrong(1, false, mp3.length + 1);
    const right = { ...off, track: { ...off.track, durationMs: 3000 } };
    const got = await stage(s, [off, { ...right, track: { ...right.track, id: 'a-2' } }]);
    expect(got.staged.map((t) => t.file !== null)).toEqual([false, true]);
  });

  it('must still be an MP3', async () => {
    const { s } = source(() => new Response('<html>'));
    const [song] = (await stage(s, [wrong(1, false, 6)])).staged;
    expect(song!.error).toBe('not an MP3');
  });

  it('is refused after two identical conversions: the download is not broken', async () => {
    const { s, tries } = source(() => new Response(mp3));
    const [song] = (await stage(s, [wrong(1, true, mp3.length)])).staged;
    expect(song!.error).toMatch(/duration/);
    expect(Object.values(tries)).toEqual([2]);
  });

  it('is asked for again while conversions differ', async () => {
    const { s, tries } = source((_id, n) => new Response(mp3.subarray(0, mp3.length - n * 500)));
    await stage(s, [wrong(1, true, mp3.length)]);
    expect(Object.values(tries)).toEqual([4]);
  });
});

describe('how much has arrived', () => {
  const counted = async (s: ContentSource, adds: PlannedAdd[]) => {
    let total = 0;
    await stageAlbum(s, adds, {
      dir: join(base, `job-${++job}`),
      preset: PRESETS['innioasis-y2']!,
      onBytes: (n) => (total += n),
    });
    return total;
  };

  it('is counted from the answers', async () => {
    const { s } = source(() => new Response(new Uint8Array(mp3)));
    expect(await counted(s, [add(1), add(2)])).toBe(2 * mp3.length);
  });

  it('is not counted twice when the source counts its own download', async () => {
    const s: ContentSource = {
      ...source(() => new Response()).s,
      fetchAudio: async (_, req) => {
        req.onBytes!(5000);
        return new Response(new Uint8Array(mp3));
      },
    };
    expect(await counted(s, [add(1), add(2)])).toBe(10_000);
  });
});
