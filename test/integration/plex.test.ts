import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import { afterAll, describe, expect, it } from 'vitest';
import type { VolumeInfo } from '../../src/main/devices/types';
import { CardStore } from '../../src/main/cards/cardStore';
import { FfmpegConverter, ffmpegCandidates } from '../../src/main/convert/ffmpeg';
import { PlexSource } from '../../src/main/plex/source';
import { runSync } from '../../src/main/sync/engine';
import { PRESETS } from '../../src/main/sync/presets';

const url = 'http://127.0.0.1:32400';
const identity = await fetch(`${url}/identity`, {
  headers: { Accept: 'application/json' },
  signal: AbortSignal.timeout(2000),
}).then(
  async (r) =>
    (await r.json()) as { MediaContainer: { machineIdentifier: string; claimed: boolean } },
  () => null,
);
// Only the unlinked dev server (`npm run dev:plex`), never someone's real one.
const usable = identity?.MediaContainer.claimed === false && existsSync('.dev/plex/config');

describe.skipIf(!usable)('PlexSource against the dev server (integration)', () => {
  const base = mkdtempSync(join(tmpdir(), 'plex-int-'));
  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const source = new PlexSource({
    serverId: identity?.MediaContainer.machineIdentifier ?? '',
    url,
    token: 'unlinked-dev-server',
    client: { clientId: 'tune-loader-int-test', appVersion: '0.0.1' },
    fetch,
    converter: new FfmpegConverter(
      ffmpegCandidates({ env: process.env, platform: process.platform }),
    ),
    tempRoot: join(base, 'converting'),
  });
  const album = async (name: string) => (await source.listAlbums()).find((a) => a.name === name)!;

  it('lists the library, searches, and shows covers', async () => {
    const albums = await source.listAlbums();
    expect(albums.map((a) => a.name)).toEqual(
      expect.arrayContaining(['Happy Songs', 'The Lion Story', 'Double Trouble', 'Late Night']),
    );
    expect((await source.listArtists()).map((a) => a.name)).toContain('Sunny Band');
    const tracks = await source.albumTracks((await album('Double Trouble')).id);
    expect(tracks.map((t) => [t.discNumber, t.trackNumber, t.name])).toEqual([
      [1, 1, 'Disc One Opener'],
      [1, 2, 'Disc One Closer'],
      [2, 1, 'Disc Two Opener'],
      [2, 2, 'Disc Two Closer'],
    ]);
    expect((await source.search('lion')).albums.map((a) => a.name)).toContain('The Lion Story');
    const lion = await album('The Lion Story');
    for (const tag of [lion.imageTag, undefined]) {
      const res = await source.fetchCover(lion.id, tag, 300);
      expect(res.headers.get('content-type')).toBe('image/jpeg');
    }
    const [first] = await source.albumTracks(lion.id);
    const part = await source.fetchPreview(first!.id, 'bytes=0-99');
    expect([part.status, (await part.arrayBuffer()).byteLength]).toEqual([206, 100]);
    expect(await source.canDownload()).toBe(true);
    await expect(source.albumTracks(`${lion.id}999`)).rejects.toMatchObject({ code: 'not-found' });
  });

  it('makes, edits and deletes playlists, including an empty one', async () => {
    const [a, b, c] = await source.albumTracks((await album('Happy Songs')).id);
    const names = async (id: string) => (await source.playlistEntries(id)).map((e) => e.track.name);
    const id = await source.createPlaylist('🚗 Tune Loader test');
    try {
      expect(await names(id)).toEqual([]);
      expect(await source.addToPlaylist(id, [a!.id, b!.id])).toHaveLength(2);
      expect(await source.addToPlaylist(id, [b!.id, c!.id])).toEqual([c!.id]);
      const last = (await source.playlistEntries(id))[2]!;
      await source.movePlaylistEntry(id, last.entryId, 0);
      expect(await names(id)).toEqual([c!.name, a!.name, b!.name]);
      await source.movePlaylistEntry(id, last.entryId, 1);
      expect(await names(id)).toEqual([a!.name, c!.name, b!.name]);
      await source.removeFromPlaylist(id, [last.entryId]);
      await source.renamePlaylist(id, 'Renamed');
      expect((await source.listPlaylists()).find((p) => p.id === id)).toMatchObject({
        name: 'Renamed',
        trackCount: 2,
      });
    } finally {
      await source.deletePlaylist(id);
    }
    expect((await source.listPlaylists()).some((p) => p.id === id)).toBe(false);
  });

  it('loads FLAC (converted here) and MP3 albums onto a card', async () => {
    const card = join(base, 'CARD');
    mkdirSync(card);
    const store = new CardStore(join(base, 'backups'), '0.0.1');
    const manifest = await store.claim(
      card,
      { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
      { profileId: 'p', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
      { source: 'plex', id: source.serverId, name: 'Dev' },
      { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    );
    const selections = await Promise.all(
      ['Happy Songs', 'The Lion Story'].map(async (name) => ({
        source: 'plex' as const,
        serverId: source.serverId,
        type: 'MusicAlbum' as const,
        id: (await album(name)).id,
        name,
        addedAt: new Date().toISOString(),
      })),
    );
    const result = await runSync(
      { ...manifest, selections },
      {
        source,
        cards: store,
        mount: card,
        stagingRoot: join(base, 'staging'),
        preset: PRESETS['innioasis-y2']!,
        bitrate: 320_000,
        retryDelay: async () => {},
      },
    );
    expect(result).toMatchObject({ status: 'done', added: 7, failed: [] });
    const dir = join(card, 'Music/Sunny Band/Happy Songs (2019)');
    expect(readdirSync(dir)).toHaveLength(5); // 4 songs and folder.jpg
    const tags = NodeID3.read(join(dir, '01 - Good Morning Sun.mp3'));
    expect(tags).toMatchObject({ title: 'Good Morning Sun', album: 'Happy Songs' });
    expect(tags.image).toBeTruthy();
    expect(existsSync(join(base, 'converting')) && readdirSync(join(base, 'converting'))).toEqual(
      [],
    );
  });
});
