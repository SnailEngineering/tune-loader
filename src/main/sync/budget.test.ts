import { describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import type { CardManifest } from '@shared/schemas/manifest';
import { neededBytes, overBy, pendingBytes, roomLeft, selectionBytes } from './budget';
import { PRESETS } from './presets';

const MB = 1024 * 1024;
const track = (id: string, sizeBytes = 8 * MB): Track => ({
  source: 'jellyfin',
  serverId: 's',
  id,
  albumId: 'a',
  album: 'A',
  name: id,
  artists: [],
  albumArtist: 'X',
  genres: [],
  durationMs: 200_000,
  file: { container: 'mp3', codec: 'mp3', sizeBytes, bitrate: 320_000 },
});

const sel = (id: string, extra: Partial<CardManifest['selections'][number]> = {}) => ({
  source: 'jellyfin' as const,
  serverId: 's',
  type: 'MusicAlbum' as const,
  id,
  name: id,
  addedAt: '2026-12-10T00:00:00.000Z',
  ...extra,
});

const file = (itemId: string, ownedBy: string[], size = 8 * MB) => ({
  path: `Music/X/A/${itemId}.mp3`,
  source: 'jellyfin' as const,
  serverId: 's',
  itemId,
  ownedBy,
  size,
  origin: { container: 'mp3' },
  output: { codec: 'mp3' as const, transcoded: false },
  writtenAt: '2026-12-10T00:00:00.000Z',
});

const manifest = (m: Partial<CardManifest>): CardManifest =>
  ({ selections: [], files: [], playlists: [], ...m }) as unknown as CardManifest;

const opts = { preset: PRESETS['innioasis-y2']!, bitrate: 320_000, cluster: 32768 };

describe('selectionBytes', () => {
  it('counts only tracks not already on the card, once each', () => {
    const m = manifest({ files: [file('t1', ['k'])] });
    const one = selectionBytes([track('t2')], m, opts);
    expect(one).toBeGreaterThan(8 * MB);
    expect(selectionBytes([track('t1'), track('t2'), track('t2')], m, opts)).toBe(one);
  });
});

describe('pendingBytes', () => {
  it('adds picked-but-not-loaded selections and frees files only taken-off ones need', () => {
    const m = manifest({
      selections: [
        sel('new', { estimatedBytes: 100 * MB }),
        sel('loaded', { estimatedBytes: 50 * MB }),
        sel('gone', { remove: true }),
        sel('hidden', { estimatedBytes: 70 * MB, unavailableSince: '2026-12-10T00:00:00.000Z' }),
      ],
      files: [
        file('a', ['jellyfin:s:MusicAlbum:loaded']),
        file('b', ['jellyfin:s:MusicAlbum:gone']),
        file('c', ['jellyfin:s:MusicAlbum:gone', 'jellyfin:s:MusicAlbum:loaded']),
      ],
    });
    expect(pendingBytes(m)).toEqual({ adding: 100 * MB, freeing: 8 * MB });
  });
});

describe('neededBytes', () => {
  const list = (id: string, mb: number) =>
    sel(id, { type: 'Playlist' as const, estimatedBytes: mb * MB });
  const m = manifest({
    selections: [
      sel('a', { estimatedBytes: 30 * MB }),
      sel('b', { estimatedBytes: 20 * MB }),
      list('p', 40),
      list('q', 35),
    ],
  });

  it('counts only what is certain: albums never share songs, playlists may', () => {
    expect(neededBytes(m, { type: 'MusicAlbum', id: 'new', bytes: 5 * MB })).toBe(55 * MB);
    expect(neededBytes(m, { type: 'Playlist', id: 'new', bytes: 5 * MB })).toBe(50 * MB);
    expect(neededBytes(m, { type: 'Playlist', id: 'new', bytes: 90 * MB })).toBe(90 * MB);
  });

  it('adds up single songs, but not twice with their album or a playlist', () => {
    const song = (id: string, albumId: string | undefined, mb: number) =>
      sel(id, { type: 'Audio' as const, albumId, estimatedBytes: mb * MB });
    const songs = manifest({
      selections: [song('s1', 'x', 10), song('s2', 'y', 10), song('s3', undefined, 10)],
    });
    const audio = { type: 'Audio' as const, id: 's4', albumId: 'z', bytes: 10 * MB };
    expect(neededBytes(songs, audio)).toBe(30 * MB);
    expect(neededBytes(songs, { type: 'MusicAlbum', id: 'x', bytes: 50 * MB })).toBe(60 * MB);
    expect(neededBytes(songs, { type: 'Playlist', id: 'p', bytes: 50 * MB })).toBe(50 * MB);
    const both = manifest({
      selections: [...songs.selections, sel('x', { estimatedBytes: 50 * MB })],
    });
    expect(pendingBytes(both).adding).toBe(70 * MB);
  });

  it('leaves out picks no load can reach', () => {
    expect(neededBytes(m, { type: 'MusicAlbum', id: 'new', bytes: 5 * MB }, () => false)).toBe(
      5 * MB,
    );
  });
});

describe('overBy', () => {
  it('keeps the safety margin and counts freed space', () => {
    const card = { freeBytes: 1000 * MB, sizeBytes: 1000 * MB };
    // margin is max(2%, 64 MB) = 64 MB
    expect(overBy({ adding: 936 * MB, freeing: 0 }, card)).toBe(0);
    expect(overBy({ adding: 940 * MB, freeing: 0 }, card)).toBe(4 * MB);
    expect(overBy({ adding: 940 * MB, freeing: 10 * MB }, card)).toBe(0);
  });
});

describe('roomLeft', () => {
  const card = { freeBytes: 1000 * MB, sizeBytes: 1000 * MB };
  const room = (adding: number, freeing = 0) => roomLeft({ adding, freeing }, card);

  it('is what can still be picked, with the margin kept back', () => {
    expect(room(0)).toBe(936 * MB);
    expect(room(900 * MB)).toBe(36 * MB);
    expect(room(900 * MB, 10 * MB)).toBe(46 * MB);
    expect(room(2000 * MB)).toBe(0);
  });

  it('is smaller than any pick that is refused', () => {
    for (const adding of [0, 500 * MB, 936 * MB]) {
      const pick = room(adding) + 1;
      expect(overBy({ adding: adding + pick, freeing: 0 }, card)).toBeGreaterThan(0);
      expect(overBy({ adding: adding + pick - 1, freeing: 0 }, card)).toBe(0);
    }
  });
});
