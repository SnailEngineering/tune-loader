import { statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlbumSummary, Track } from '@shared/library';
import { NetError } from '../net/errors';
import type { ContentSource } from '../sources/contentSource';
import { LibraryCache } from './libraryCache';

const album = (id: string, name: string): AlbumSummary => ({
  source: 'jellyfin',
  serverId: 's1',
  id,
  name,
  sortName: name,
  albumArtist: 'A',
  albumArtistIds: [],
});
const track = (id: string): Track => ({
  source: 'jellyfin',
  serverId: 's1',
  id,
  albumId: 'a1',
  album: 'Album',
  name: id,
  artists: ['A'],
  albumArtist: 'A',
  genres: [],
  durationMs: 1000,
  file: { container: 'flac' },
});

function fakeSource(): ContentSource & { online: boolean; albums: AlbumSummary[] } {
  const offline = () => Promise.reject(new NetError('unreachable', 'offline'));
  const src = {
    kind: 'jellyfin' as const,
    serverId: 's1',
    online: true,
    albums: [album('a1', 'One')],
    listAlbums: () => (src.online ? Promise.resolve(src.albums) : offline()),
    listArtists: () => (src.online ? Promise.resolve([]) : offline()),
    listPlaylists: () => (src.online ? Promise.resolve([]) : offline()),
    albumTracks: () => (src.online ? Promise.resolve([track('t1'), track('t2')]) : offline()),
    playlistEntries: () => Promise.resolve([]),
    search: () => Promise.resolve({ artists: [], albums: [], tracks: [] }),
    fetchCover: () => offline() as Promise<Response>,
    fetchAudio: () => offline() as Promise<Response>,
    fetchPreview: () => offline() as Promise<Response>,
    createPlaylist: () => Promise.resolve('p'),
    renamePlaylist: () => Promise.resolve(),
    deletePlaylist: () => Promise.resolve(),
    addToPlaylist: () => Promise.resolve([]),
    removeFromPlaylist: () => Promise.resolve(),
    movePlaylistEntry: () => Promise.resolve(),
  };
  return src;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'libcache-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('LibraryCache', () => {
  it('is empty before the first refresh, then serves from disk across instances', async () => {
    const src = fakeSource();
    const cache = new LibraryCache(dir, src, 'u1');
    expect(await cache.loadCached()).toBeNull();
    await cache.refresh(() => new Date('2026-12-09T00:00:00Z'));

    src.online = false;
    const again = new LibraryCache(dir, src, 'u1');
    const snap = await again.loadCached();
    expect(snap?.albums.map((a) => a.name)).toEqual(['One']);
    expect(snap?.fetchedAt).toBe('2026-12-09T00:00:00.000Z');
    await expect(again.refresh()).rejects.toMatchObject({ code: 'unreachable' });
  });

  it('writes only what is new, and keeps a newer answer when an older one comes late', async () => {
    const src = fakeSource();
    const cache = new LibraryCache(dir, src, 'u1');
    await cache.refresh();
    const file = join(cache.dir, 'library.json');
    const { ino } = statSync(file);
    await cache.refresh();
    expect(statSync(file).ino).toBe(ino);

    let answer = (_: AlbumSummary[]) => {};
    vi.spyOn(src, 'listAlbums').mockReturnValueOnce(new Promise((r) => (answer = r)));
    const slow = cache.refresh();
    src.albums = [album('a1', 'One'), album('a2', 'Two')];
    await cache.refresh();
    answer([album('a1', 'One')]);
    expect((await slow).albums).toHaveLength(2);
    const saved = await new LibraryCache(dir, src, 'u1').loadCached();
    expect(saved?.albums).toHaveLength(2);
  });

  it('keeps separate caches per user (PLAN Q2)', async () => {
    const src = fakeSource();
    await new LibraryCache(dir, src, 'kid-a').refresh();
    expect(await new LibraryCache(dir, src, 'kid-b').loadCached()).toBeNull();
  });

  it('serves album tracks from cache when offline', async () => {
    const src = fakeSource();
    const cache = new LibraryCache(dir, src, 'u1');
    expect((await cache.albumTracks('a1')).fromCache).toBe(false);
    src.online = false;
    const offline = await cache.albumTracks('a1');
    expect(offline.fromCache).toBe(true);
    expect(offline.tracks.map((t) => t.id)).toEqual(['t1', 't2']);
    await expect(cache.albumTracks('never-seen')).rejects.toMatchObject({ code: 'unreachable' });
  });

  it('serves a playlist from cache when offline, as last opened or changed here', async () => {
    const src = fakeSource();
    const cache = new LibraryCache(dir, src, 'u1');
    const names = async () => {
      const { entries, fromCache } = await cache.playlistEntries('p1');
      return [entries.map((e) => e.track.id), fromCache];
    };
    const entry = (id: string) => ({ entryId: id, track: track(id) });
    const list = vi.spyOn(src, 'playlistEntries').mockResolvedValue([entry('t1')]);
    expect(await names()).toEqual([['t1'], false]);
    list.mockRejectedValue(new NetError('unreachable', 'offline'));
    expect(await names()).toEqual([['t1'], true]);

    // Asked for before the edit, answered after it.
    let answer = (_: ReturnType<typeof entry>[]) => {};
    list.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const slow = cache.playlistEntries('p1');
    await cache.savePlaylist('p1', [entry('t1'), entry('t2')]);
    answer([entry('t1')]);
    await slow;
    expect(await names()).toEqual([['t1', 't2'], true]);
  });

  it('does not bring back what is gone or no longer allowed', async () => {
    const src = fakeSource();
    const cache = new LibraryCache(dir, src, 'u1');
    await cache.playlistEntries('p1');
    await cache.albumTracks('a1');
    for (const code of ['not-found', 'forbidden'] as const) {
      const gone = () => Promise.reject(new NetError(code, 'gone'));
      vi.spyOn(src, 'playlistEntries').mockImplementation(gone);
      vi.spyOn(src, 'albumTracks').mockImplementation(gone);
      await expect(cache.playlistEntries('p1')).rejects.toMatchObject({ code });
      await expect(cache.albumTracks('a1')).rejects.toMatchObject({ code });
    }
  });

  it('shows the answer even if no copy can be kept', async () => {
    const cache = new LibraryCache(join(dir, 'a-file', 'x'), fakeSource(), 'u1');
    writeFileSync(join(dir, 'a-file'), '');
    expect((await cache.albumTracks('a1')).tracks).toHaveLength(2);
  });
});
