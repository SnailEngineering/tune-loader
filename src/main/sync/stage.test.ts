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
    const [song] = await stage(s, [add(1)]);
    expect(song!.file).not.toBeNull();
    expect(Object.values(tries)).toEqual([2]);
  });
});
