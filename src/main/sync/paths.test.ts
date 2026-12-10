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
