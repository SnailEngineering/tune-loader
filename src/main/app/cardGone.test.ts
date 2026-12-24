import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { VolumeInfo } from '../devices/types';
import { cardGone } from './cardGone';

const mount = mkdtempSync(join(tmpdir(), 'tl-gone-'));
afterAll(() => rmSync(mount, { recursive: true, force: true }));

/** A watcher whose n-th look finds `looks[n]`: a mount point, or nothing. */
function watcher(looks: (string | null)[]) {
  const seen = { polls: 0, waited: [] as number[] };
  let now: VolumeInfo[] = [];
  return {
    seen,
    wait: async (ms: number) => void seen.waited.push(ms),
    pollAfresh: async () => {
      const at = looks[seen.polls++] ?? null;
      now = at === null ? [] : [{ id: 'v', mountPoint: at } as VolumeInfo];
      return [];
    },
    allVolumes: () => now,
  };
}

describe('cardGone', () => {
  it.each<[string, (string | null)[], boolean, number]>([
    ['a card that stays', [mount, mount, mount], false, 3],
    ['a card pulled out', [null], true, 1],
    ['a card the system is slow to drop', [mount, null], true, 2],
    ['a card that came back somewhere else', [tmpdir()], true, 1],
    ['a mount folder that has gone', [join(mount, 'no')], true, 1],
  ])('%s', async (_l, looks, gone, polls) => {
    const w = watcher(looks);
    expect(await cardGone(w, 'v', mount, w.wait)).toBe(gone);
    expect(w.seen.polls).toBe(polls);
    expect(w.seen.waited).toEqual(new Array(polls - 1).fill(1500));
  });
});
