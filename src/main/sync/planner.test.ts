import { describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import type { ManifestFile } from '@shared/schemas/manifest';
import { fits, plan, type PlanInput } from './planner';
import { PRESETS } from './presets';

const track = (id: string, albumId = 'alb1', n = 1): Track => ({
  source: 'jellyfin',
  serverId: 's',
  id,
  albumId,
  album: albumId === 'alb1' ? 'Happy Songs' : 'Lion Story',
  name: `Song ${id}`,
  artists: ['Band'],
  albumArtist: 'Band',
  trackNumber: n,
  genres: [],
  durationMs: 100_000,
  file: { container: 'mp3', codec: 'mp3', bitrate: 320_000, sizeBytes: 4_000_000 },
});

const file = (
  itemId: string,
  path: string,
  size: number,
  ownedBy = ['sel:A'],
  albumId = 'alb1',
): ManifestFile => ({
  path,
  source: 'jellyfin',
  serverId: 's',
  itemId,
  albumId,
  ownedBy,
  size,
  origin: { container: 'mp3' },
  output: { codec: 'mp3', transcoded: false },
  writtenAt: '2026-12-09T00:00:00.000Z',
});

const base = (over: Partial<PlanInput>): PlanInput => ({
  desired: [],
  manifestFiles: [],
  card: new Map(),
  preset: PRESETS['innioasis-y2']!,
  asciiOnly: false,
  musicRoot: 'Music',
  bitrate: 320_000,
  cluster: 32768,
  ...over,
});

const A1 = 'Music/Band/Happy Songs/01 - Song a1.mp3';
const A2 = 'Music/Band/Happy Songs/02 - Song a2.mp3';

describe('plan (PLAN §5.4)', () => {
  it('adds everything to an empty card, album by album in selection order', () => {
    const p = plan(
      base({
        desired: [
          { key: 'sel:B', tracks: [track('b1', 'alb2')] },
          { key: 'sel:A', tracks: [track('a1'), track('a2', 'alb1', 2)] },
        ],
      }),
    );
    expect(p.adds.map((a) => a.track.id)).toEqual(['b1', 'a1', 'a2']);
    expect(p.adds.map((a) => a.path)).toEqual(['Music/Band/Lion Story/01 - Song b1.mp3', A1, A2]);
    expect(p.deletes).toEqual([]);
    expect(p.bytesToAdd).toBeGreaterThan(3 * 4_000_000);
  });

  it('leaves an album that an older version split over two folders where it is', () => {
    const split = 'Music/Band/Happy So~1/02 - Song a2.mp3';
    const p = plan(
      base({
        desired: [{ key: 'sel:A', tracks: [track('a1'), track('a2', 'alb1', 2)] }],
        manifestFiles: [file('a1', A1, 100), file('a2', split, 200)],
        card: new Map([
          [A1, 100],
          [split, 200],
        ]),
      }),
    );
    expect([p.adds, p.deletes, p.forgets]).toEqual([[], [], []]);
    expect(p.keeps.map((f) => f.path)).toEqual([A1, split]);
  });

  it('keeps present files: re-running a completed sync is a no-op', () => {
    const p = plan(
      base({
        desired: [{ key: 'sel:A', tracks: [track('a1'), track('a2', 'alb1', 2)] }],
        manifestFiles: [file('a1', A1, 100), file('a2', A2, 200)],
        card: new Map([
          [A1, 100],
          [A2, 200],
        ]),
      }),
    );
    expect(p.adds).toEqual([]);
    expect(p.deletes).toEqual([]);
    expect(p.keeps.map((k) => k.itemId)).toEqual(['a1', 'a2']);
  });

  it('re-adds a file the kid deleted on the player, at the same path', () => {
    const p = plan(
      base({
        desired: [{ key: 'sel:A', tracks: [track('a1')] }],
        manifestFiles: [file('a1', A1, 100)],
        card: new Map(),
      }),
    );
    expect(p.adds).toMatchObject([{ path: A1, readd: true }]);
  });

  it('re-adds a file whose size changed (corruption)', () => {
    const p = plan(
      base({
        desired: [{ key: 'sel:A', tracks: [track('a1')] }],
        manifestFiles: [file('a1', A1, 100)],
        card: new Map([[A1, 50]]),
      }),
    );
    expect(p.adds).toMatchObject([{ path: A1, readd: true }]);
  });

  it('writes again what now stands for something else, in the room it had', () => {
    const now = (stamp?: string) => ({ ...track('a1'), stamp });
    const on = (etag?: string) => ({ ...file('a1', A1, 100), origin: { container: 'm4b', etag } });
    const go = (t: Track, f: ManifestFile) =>
      plan(
        base({
          desired: [{ key: 'sel:A', tracks: [t] }],
          manifestFiles: [f],
          card: new Map([[A1, 100]]),
        }),
      );
    const p = go(now('6-14'), on('6-10'));
    expect(p.adds).toMatchObject([{ path: A1, readd: true }]);
    expect(p).toMatchObject({ keeps: [], deletes: [], bytesFreed: 100 });
    // The same, or nothing to go by: an older version noted none.
    for (const [t, f] of [
      ['6-14', '6-14'],
      ['6-14', undefined],
      [undefined, '6-14'],
    ])
      expect(go(now(t), on(f))).toMatchObject({ adds: [], bytesFreed: 0 });
  });

  it('gives it a new name, in the same folder, if it is now another kind of file', () => {
    const old = A1.replace(/mp3$/, 'm4a');
    const p = plan(
      base({
        desired: [{ key: 'sel:A', tracks: [{ ...track('a1'), stamp: '6-14' }] }],
        manifestFiles: [{ ...file('a1', old, 100), origin: { container: 'm4b', etag: '6-10' } }],
        card: new Map([[old, 100]]),
      }),
    );
    expect(p.deletes.map((f) => f.path)).toEqual([old]);
    expect(p.adds).toMatchObject([{ path: A1, readd: false }]);
    expect(p.bytesFreed).toBe(100);
  });

  it('deletes unwanted files only when the size still matches; otherwise forgets them', () => {
    const p = plan(
      base({
        manifestFiles: [file('a1', A1, 100), file('a2', A2, 200)],
        card: new Map([
          [A1, 100],
          [A2, 999],
        ]),
      }),
    );
    expect(p.deletes.map((d) => d.itemId)).toEqual(['a1']);
    expect(p.forgets.map((d) => d.itemId)).toEqual(['a2']);
    expect(p.bytesFreed).toBe(100);
  });

  it('never overwrites a foreign file at the planned path', () => {
    const p = plan(
      base({ desired: [{ key: 'sel:A', tracks: [track('a1')] }], card: new Map([[A1, 5]]) }),
    );
    expect(p.adds[0]!.path).not.toBe(A1);
    expect(p.adds[0]!.path).toBe('Music/Band/Happy Songs (2)/01 - Song a1.mp3');
  });

  it('a track shared by an album and a playlist is written once, owned by both', () => {
    const t = track('a1');
    const p = plan(
      base({
        desired: [
          { key: 'sel:A', tracks: [t] },
          { key: 'sel:P', tracks: [t] },
        ],
      }),
    );
    expect(p.adds).toHaveLength(1);
    expect(p.adds[0]!.ownedBy).toEqual(['sel:A', 'sel:P']);
  });

  it('removing the album keeps a track the playlist still needs', () => {
    const p = plan(
      base({
        desired: [{ key: 'sel:P', tracks: [track('a1')] }],
        manifestFiles: [file('a1', A1, 100, ['sel:A', 'sel:P']), file('a2', A2, 200, ['sel:A'])],
        card: new Map([
          [A1, 100],
          [A2, 200],
        ]),
      }),
    );
    expect(p.keeps).toMatchObject([{ itemId: 'a1', ownedBy: ['sel:P'] }]);
    expect(p.deletes.map((d) => d.itemId)).toEqual(['a2']);
  });

  it('new tracks of a partly synced album go into its existing folder', () => {
    const p = plan(
      base({
        desired: [{ key: 'sel:A', tracks: [track('a1'), track('a2', 'alb1', 2)] }],
        manifestFiles: [file('a1', 'Music/Renamed/Old/01 - x.mp3', 100)],
        card: new Map([['Music/Renamed/Old/01 - x.mp3', 100]]),
      }),
    );
    expect(p.adds.map((a) => a.path)).toEqual(['Music/Renamed/Old/02 - Song a2.mp3']);
  });

  it('keeps files of pinned (unavailable) selections instead of deleting them', () => {
    const p = plan(
      base({
        desired: [],
        manifestFiles: [file('a1', A1, 100, ['sel:A']), file('a2', A2, 200, ['sel:A'])],
        card: new Map([[A1, 100]]),
        pinned: new Set(['sel:A']),
      }),
    );
    expect(p.deletes).toEqual([]);
    expect(p.keeps.map((k) => k.itemId)).toEqual(['a1']);
    expect(p.forgets.map((k) => k.itemId)).toEqual(['a2']);
  });

  it('fits() refuses plans bigger than free space + deletes − margin', () => {
    const p = plan(base({ desired: [{ key: 'sel:A', tracks: [track('a1')] }] }));
    expect(fits(p, { freeBytes: 1e9, sizeBytes: 2e9 }).fits).toBe(true);
    const tight = fits(p, { freeBytes: 64 * 1024 * 1024, sizeBytes: 2e9 });
    expect(tight.fits).toBe(false);
    expect(tight.shortBy).toBeGreaterThan(0);
  });
});
