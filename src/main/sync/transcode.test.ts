import { describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import { PRESETS } from './presets';
import { decideOutput } from './transcode';

const track = (file: Partial<Track['file']>): Track => ({
  source: 'jellyfin',
  serverId: 's',
  id: 't',
  albumId: 'a',
  album: 'A',
  name: 'T',
  artists: [],
  albumArtist: 'X',
  genres: [],
  durationMs: 180_000,
  file: { container: 'mp3', sizeBytes: 5e6, ...file },
});

const y2 = PRESETS['innioasis-y2']!;
const modern = PRESETS['modern']!;

describe('decideOutput (PLAN §5.3)', () => {
  it.each<[string, Partial<Track['file']>, boolean, string]>([
    ['MP3 320 CBR', { codec: 'mp3', bitrate: 320_000, sampleRate: 44_100 }, false, 'mp3'],
    ['MP3 VBR ~245k', { codec: 'mp3', bitrate: 245_000, sampleRate: 44_100 }, false, 'mp3'],
    ['MP3 VBR peak slightly over 320', { codec: 'mp3', bitrate: 327_000 }, false, 'mp3'],
    ['MP3 without bitrate info', { codec: 'mp3' }, false, 'mp3'],
    ['MP3 by container only', { container: 'mp3' }, false, 'mp3'],
    ['MP3 at 96 kHz', { codec: 'mp3', sampleRate: 96_000 }, true, 'mp3'],
    ['MP3 absurd bitrate', { codec: 'mp3', bitrate: 1_411_000 }, true, 'mp3'],
    ['FLAC', { container: 'flac', codec: 'flac', bitrate: 900_000 }, true, 'mp3'],
    ['ALAC in m4a', { container: 'm4a', codec: 'alac' }, true, 'mp3'],
    ['WAV', { container: 'wav', codec: 'pcm_s16le' }, true, 'mp3'],
    ['OGG Vorbis', { container: 'ogg', codec: 'vorbis' }, true, 'mp3'],
    ['Opus', { container: 'ogg', codec: 'opus' }, true, 'mp3'],
    ['WMA', { container: 'asf', codec: 'wmav2' }, true, 'mp3'],
    ['AAC on Y2 (transcode)', { container: 'm4a', codec: 'aac' }, true, 'mp3'],
    ['missing size', { codec: 'mp3', sizeBytes: undefined }, true, 'mp3'],
    ['unknown codec', { container: 'xyz', codec: 'mystery' }, true, 'mp3'],
  ])('%s', (_l, file, transcode, ext) => {
    const d = decideOutput(track(file), y2, 320_000);
    expect(d.transcode).toBe(transcode);
    expect(d.ext).toBe(ext);
    if (transcode) expect(d.bitrate).toBe(320_000);
  });

  it('copies AAC on a preset that supports it', () => {
    expect(
      decideOutput(track({ container: 'm4a', codec: 'aac', bitrate: 256_000 }), modern, 320_000),
    ).toEqual({
      transcode: false,
      codec: 'aac',
      ext: 'm4a',
      bitrate: 256_000,
    });
  });

  it('uses the parent bitrate for transcodes', () => {
    expect(decideOutput(track({ container: 'flac', codec: 'flac' }), y2, 192_000).bitrate).toBe(
      192_000,
    );
    // Jellyfin's stereo MP3 cap
    expect(
      decideOutput(track({ container: 'flac', codec: 'flac' }), y2, 320_000, 256_000).bitrate,
    ).toBe(256_000);
  });
});
