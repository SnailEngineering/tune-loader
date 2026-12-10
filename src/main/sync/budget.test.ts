import { describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import type { CardManifest } from '@shared/schemas/manifest';
import { overBy, pendingBytes, selectionBytes } from './budget';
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

describe('overBy', () => {
  it('keeps the safety margin and counts freed space', () => {
    const card = { freeBytes: 1000 * MB, sizeBytes: 1000 * MB };
    // margin is max(2%, 64 MB) = 64 MB
    expect(overBy({ adding: 936 * MB, freeing: 0 }, card)).toBe(0);
    expect(overBy({ adding: 940 * MB, freeing: 0 }, card)).toBe(4 * MB);
    expect(overBy({ adding: 940 * MB, freeing: 10 * MB }, card)).toBe(0);
  });
});
