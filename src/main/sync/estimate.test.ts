import { describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import { ART_OVERHEAD, availableBytes, estimateTrackBytes, TAG_OVERHEAD } from './estimate';

const track = (file: Partial<Track['file']>, durationMs = 200_000): Track => ({
  source: 'jellyfin',
  serverId: 's',
  id: 't',
  albumId: 'a',
  album: 'A',
  name: 'T',
  artists: [],
  albumArtist: 'X',
  genres: [],
  durationMs,
  file: { container: 'mp3', ...file },
});

describe('estimateTrackBytes', () => {
  it('copy uses the source size plus overhead, rounded to the cluster', () => {
    const b = estimateTrackBytes(
      track({ sizeBytes: 8_000_000 }),
      { transcode: false, codec: 'mp3', ext: 'mp3' },
      { cluster: 32768, withArt: true },
    );
    expect(b % 32768).toBe(0);
    expect(b).toBeGreaterThanOrEqual(8_000_000 + TAG_OVERHEAD + ART_OVERHEAD);
    expect(b - (8_000_000 + TAG_OVERHEAD + ART_OVERHEAD)).toBeLessThan(32768);
  });

  it('transcode uses duration × bitrate', () => {
    const b = estimateTrackBytes(
      track({ container: 'flac', sizeBytes: 30e6 }),
      { transcode: true, codec: 'mp3', ext: 'mp3', bitrate: 320_000 },
      { cluster: 4096, withArt: false },
    );
    // 200 s × 40 000 B/s × 1.01 = 8.08 MB
    expect(b).toBeGreaterThan(8_080_000);
    expect(b).toBeLessThan(8_080_000 + TAG_OVERHEAD + 4096);
  });
});

describe('availableBytes', () => {
  it('subtracts max(2%, 64 MB) and adds freed bytes', () => {
    expect(availableBytes({ freeBytes: 1e9, cardBytes: 1e9, freedByDeletes: 0 })).toBe(
      1e9 - 64 * 1024 * 1024,
    );
    expect(availableBytes({ freeBytes: 10e9, cardBytes: 64e9, freedByDeletes: 1e9 })).toBe(
      11e9 - 64e9 * 0.02,
    );
    expect(availableBytes({ freeBytes: 0, cardBytes: 1e9, freedByDeletes: 0 })).toBe(0);
  });
});
