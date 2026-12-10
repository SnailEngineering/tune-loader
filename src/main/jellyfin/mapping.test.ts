import { describe, expect, it } from 'vitest';
import { musicBrainzFrom, toAlbum, toTrack } from './mapping';

describe('musicBrainzFrom', () => {
  it('keeps valid UUIDs and drops junk', () => {
    expect(
      musicBrainzFrom({
        MusicBrainzAlbum: '31039001-36E2-4AD0-AC15-5732C5962905',
        MusicBrainzReleaseGroup: 'not-a-uuid',
        Tmdb: '123',
      }),
    ).toEqual({ album: '31039001-36e2-4ad0-ac15-5732c5962905' });
    expect(musicBrainzFrom({})).toBeUndefined();
    expect(musicBrainzFrom(null)).toBeUndefined();
  });
});

describe('toAlbum', () => {
  it('maps a Jellyfin album', () => {
    const a = toAlbum('srv', {
      Id: 'alb1',
      Name: 'The Lion Story',
      SortName: 'lion story',
      AlbumArtist: 'Lion Pride',
      AlbumArtists: [{ Id: 'art1', Name: 'Lion Pride' }],
      ProductionYear: 1994,
      ChildCount: 3,
      RunTimeTicks: 180_000_000,
      ImageTags: { Primary: 'tag1' },
      DateCreated: '2026-12-09T22:00:00.0000000Z',
    });
    expect(a).toMatchObject({
      source: 'jellyfin',
      serverId: 'srv',
      id: 'alb1',
      albumArtistIds: ['art1'],
      year: 1994,
      trackCount: 3,
      durationMs: 18_000,
      imageTag: 'tag1',
    });
  });
});

describe('toTrack', () => {
  it('maps file facts from MediaSources[0]', () => {
    const t = toTrack('srv', {
      Id: 't1',
      Name: 'Roar Loud',
      AlbumId: 'alb1',
      Album: 'The Lion Story',
      AlbumArtist: 'Lion Pride',
      Artists: ['Lion Pride'],
      IndexNumber: 2,
      ParentIndexNumber: 1,
      RunTimeTicks: 60_000_000,
      MediaSources: [
        {
          Container: 'MP3',
          Size: 240_000,
          Bitrate: 320_000,
          MediaStreams: [
            { Type: 'Audio', Codec: 'mp3', BitRate: 320_000, SampleRate: 44_100, Channels: 2 },
          ],
        },
      ],
    });
    expect(t.file).toEqual({
      container: 'mp3',
      codec: 'mp3',
      bitrate: 320_000,
      sampleRate: 44_100,
      channels: 2,
      sizeBytes: 240_000,
    });
    expect(t.durationMs).toBe(6000);
    expect(t.trackNumber).toBe(2);
  });

  it('throws on items without an Id', () => {
    expect(() => toTrack('srv', { Name: 'x' })).toThrow(/Id/);
  });
});
