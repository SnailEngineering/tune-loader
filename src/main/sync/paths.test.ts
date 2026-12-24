import { describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import { planAlbumPaths, pathState } from './paths';
import { PRESETS } from './presets';

let n = 0;
const t = (over: Partial<Track>): Track => ({
  source: 'jellyfin',
  serverId: 's',
  id: `t${++n}`,
  albumId: 'alb1',
  album: 'Happy Songs',
  name: 'Song',
  artists: ['Sunny Band'],
  albumArtist: 'Sunny Band',
  genres: [],
  durationMs: 1000,
  file: { container: 'flac' },
  ...over,
});
const y2 = PRESETS['innioasis-y2']!;
const mp3 = () => 'mp3';
const empty = () => pathState('Music', [], []);

describe('planAlbumPaths (PLAN §5.1)', () => {
  it('artist/album (year)/NN - title', () => {
    const tracks = [
      t({ trackNumber: 1, name: 'Good Morning', year: 2020 }),
      t({ trackNumber: 2, name: 'Sunshine', year: 2020 }),
    ];
    expect([...planAlbumPaths(tracks, mp3, y2, false, empty()).values()]).toEqual([
      'Music/Sunny Band/Happy Songs (2020)/01 - Good Morning.mp3',
      'Music/Sunny Band/Happy Songs (2020)/02 - Sunshine.mp3',
    ]);
  });

  it('multi-disc uses d-NN in one folder', () => {
    const tracks = [
      t({ discNumber: 1, trackNumber: 1, name: 'A' }),
      t({ discNumber: 2, trackNumber: 1, name: 'B' }),
    ];
    expect([...planAlbumPaths(tracks, mp3, y2, false, empty()).values()]).toEqual([
      'Music/Sunny Band/Happy Songs/1-01 - A.mp3',
      'Music/Sunny Band/Happy Songs/2-01 - B.mp3',
    ]);
  });

  it('compilations without album artist go under Various Artists', () => {
    const tracks = [
      t({ albumArtist: '', artists: ['X'], album: 'Party', trackNumber: 1, name: 'One' }),
      t({ albumArtist: '', artists: ['Y'], album: 'Party', trackNumber: 2, name: 'Two' }),
    ];
    expect([...planAlbumPaths(tracks, mp3, y2, false, empty()).values()][0]).toBe(
      'Music/Various Artists/Party/01 - One.mp3',
    );
  });

  it('flat preset is depth 2 and ascii', () => {
    const tracks = [t({ albumArtist: 'Ñandú', album: 'Café', trackNumber: 3, name: 'Señor' })];
    expect([
      ...planAlbumPaths(tracks, mp3, PRESETS['very-basic']!, false, empty()).values(),
    ]).toEqual(['Music/Nandu - Cafe/03 - Senor.mp3']);
  });

  it('reuses manifest paths and the album folder for newly added tracks', () => {
    const a = t({ id: 'x1', trackNumber: 1, name: 'One' });
    const b = t({ id: 'x2', trackNumber: 2, name: 'Two' });
    const state = pathState(
      'Music',
      [{ path: 'Music/Old Name/Old Album/01 - One.mp3', itemId: 'x1', albumId: 'alb1' }],
      [],
    );
    expect([...planAlbumPaths([a, b], mp3, y2, false, state).values()]).toEqual([
      'Music/Old Name/Old Album/01 - One.mp3',
      'Music/Old Name/Old Album/02 - Two.mp3',
    ]);
  });

  it('keeps folder case when only other tracks of the album are on the card', () => {
    const state = pathState(
      'Music',
      [{ path: 'Music/Old Name/Old Album/09 - Nine.mp3', itemId: 'x9', albumId: 'alb1' }],
      [],
    );
    expect([
      ...planAlbumPaths([t({ trackNumber: 1, name: 'One' })], mp3, y2, false, state).values(),
    ]).toEqual(['Music/Old Name/Old Album/01 - One.mp3']);
  });

  it('a folder used by foreign files or another album gets (2)', () => {
    const state = pathState(
      'Music',
      [{ path: 'Music/Sunny Band/Happy Songs/01 - X.mp3', itemId: 'o', albumId: 'other' }],
      [],
    );
    expect([
      ...planAlbumPaths([t({ trackNumber: 1, name: 'A' })], mp3, y2, false, state).values(),
    ]).toEqual(['Music/Sunny Band/Happy Songs (2)/01 - A.mp3']);
    const foreign = pathState('Music', [], ['Music/Sunny Band/Happy Songs/mine.mp3']);
    expect([
      ...planAlbumPaths([t({ trackNumber: 1, name: 'A' })], mp3, y2, false, foreign).values(),
    ]).toEqual(['Music/Sunny Band/Happy Songs (2)/01 - A.mp3']);
  });

  it('same-name tracks dedupe case-insensitively', () => {
    const tracks = [t({ name: 'Intro' }), t({ name: 'INTRO' })];
    expect([...planAlbumPaths(tracks, mp3, y2, false, empty()).values()]).toEqual([
      'Music/Sunny Band/Happy Songs/Intro.mp3',
      'Music/Sunny Band/Happy Songs/INTRO (2).mp3',
    ]);
  });

  it('keeps every path within 180 chars', () => {
    const long = 'L'.repeat(120);
    const tracks = [t({ albumArtist: long, album: long, trackNumber: 1, name: long })];
    const [p] = [...planAlbumPaths(tracks, mp3, y2, false, empty()).values()];
    expect(p!.length).toBeLessThanOrEqual(180);
    expect(p!.endsWith('.mp3')).toBe(true);
  });
});

describe('songs without an album', () => {
  const loose = (artist: string, over: Partial<Track> = {}) =>
    t({ albumId: '', album: '', albumArtist: artist, artists: [artist], ...over });

  it('share their artist’s Unknown Album folder, now and later, whatever the year', () => {
    const state = empty();
    const first = planAlbumPaths([loose('Ann', { name: 'A', year: 1999 })], mp3, y2, false, state);
    expect([...first.values()]).toEqual(['Music/Ann/Unknown Album/A.mp3']);
    const next = pathState(
      'Music',
      [{ path: 'Music/Ann/Unknown Album/A.mp3', itemId: 'a' }],
      ['Music/Ann/Unknown Album/A.mp3'],
    );
    const later = planAlbumPaths([loose('ANN', { name: 'B', year: 2001 })], mp3, y2, false, next);
    expect([...later.values()]).toEqual(['Music/ANN/Unknown Album/B.mp3']);
  });

  it('keep out of a real album of that name', () => {
    const state = pathState(
      'Music',
      [{ path: 'Music/Ann/Unknown Album/1.mp3', itemId: 'x', albumId: 'real' }],
      [],
    );
    expect([
      ...planAlbumPaths([loose('Ann', { name: 'A' })], mp3, y2, false, state).values(),
    ]).toEqual(['Music/Ann/Unknown Album (2)/A.mp3']);
  });
});

describe('long names', () => {
  const author = 'Some Author With A Really Long Name And Friends feat. Everybody';
  const series = 'The Extraordinarily Long And Winding Adventures Of Somebo';
  const names = [5, 30, 60].map((n) => 'Chapter '.padEnd(n, 'x'));
  const album = (albumId: string, title: string, over: Partial<Track> = {}) =>
    names.map((name, i) =>
      t({ albumId, album: title, albumArtist: author, trackNumber: i + 1, name, ...over }),
    );
  const folderOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
  const planned = (tracks: Track[], state = empty(), preset = y2) => [
    ...planAlbumPaths(tracks, mp3, preset, false, state).values(),
  ];

  /** Each album in one folder of its own, all paths distinct and short enough. */
  function check(albums: string[][]) {
    const all = albums.flat();
    expect(new Set(all.map((p) => p.toLowerCase())).size).toBe(all.length);
    for (const p of all) expect(p.length).toBeLessThanOrEqual(180);
    for (const paths of albums) expect(new Set(paths.map(folderOf)).size).toBe(1);
    expect(new Set(albums.map((a) => folderOf(a[0]!).toLowerCase())).size).toBe(albums.length);
  }

  it('keeps each album in one folder, even when shortening makes two names alike', () => {
    const state = empty();
    const one = planned(album('v1', `${series} Vol 1`), state);
    const two = planned(album('v2', `${series} Vol 2`), state);
    check([one, two]);
    expect(folderOf(one[0]!)).toMatch(/~1$/);
    expect(folderOf(two[0]!)).toMatch(/~1 \(2\)$/);
  });

  it('shortens the artist once the album part is as short as it goes', () => {
    const state = empty();
    const preset = { ...y2, maxComponent: 200 };
    const books = (id: string) =>
      planned(
        album(id, 'Alphabet', { albumArtist: 'A'.repeat(150), name: 'n'.repeat(60), book: true }),
        state,
        preset,
      );
    const out = [books('a'), books('b')];
    check(out);
    expect(out[0]![0]).toMatch(/^Audiobooks\/A+~1\/Alph~1\//);
    expect(out[1]![0]).toMatch(/^Audiobooks\/A+~1\/Alph~1 \(2\)\//);
  });

  it('works for the flat layout', () => {
    const state = empty();
    const flat = { ...PRESETS['very-basic']!, maxComponent: 200 };
    const of = (id: string) =>
      planned(album(id, 'B'.repeat(150), { name: 'n'.repeat(150) }), state, flat);
    check([of('a'), of('b')]);
  });

  it('keeps a known folder when a longer song is added later', () => {
    const state = empty();
    const [first] = planned([t({ album: series, albumArtist: author, name: 'Short' })], state);
    const later = planned(
      [
        t({ album: series, albumArtist: author, name: 'x'.repeat(60) }),
        t({ album: series, albumArtist: author, name: 'x'.repeat(60) }),
      ],
      state,
    );
    check([[first!, ...later]]);
  });

  it('holds for 500 long albums that share beginnings', () => {
    let seed = 42;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const word = () => ['Aaaa', 'Bbbbbbbb', 'Cc', 'The Long Story'][rand(4)]!;
    const long = (words: number) => Array.from({ length: words }, word).join(' ');
    const artists = [long(12), long(20), long(3)];
    const state = empty();
    const out = Array.from({ length: 500 }, (_, i) => {
      const title = `${long(rand(14))} ${rand(30)}`;
      const albumArtist = artists[rand(3)]!;
      return planned(
        Array.from({ length: 1 + rand(3) }, (_, n) =>
          t({
            albumId: `r${i}`,
            album: title,
            albumArtist,
            trackNumber: n + 1,
            name: long(rand(20)),
          }),
        ),
        state,
      );
    });
    check(out);
  });
});
