import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { AlbumSummary, ArtistSummary, PlaylistSummary, Track } from '@shared/library';
import type { ContentSource } from '../sources/contentSource';
import { atomicWriteJson, readJsonWithFallback } from '../storage/atomicJson';

/**
 * Per-account library cache (PLAN §3.3, Q2): `<root>/<source>-<serverId>/<userId>/library.json`
 * plus `albums/<albumId>.json` for track lists. Browsing renders from here instantly and
 * keeps working when the server is offline; `refresh()` replaces it from the source.
 */

const LibrarySnapshotFile = z.object({
  schema: z.literal(1),
  fetchedAt: z.string(),
  albums: z.array(z.any()),
  artists: z.array(z.any()),
  playlists: z.array(z.any()),
});

export interface LibrarySnapshot {
  fetchedAt: string;
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
}

const AlbumTracksFile = z.object({
  schema: z.literal(1),
  fetchedAt: z.string(),
  tracks: z.array(z.any()),
});

const safeSegment = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');

export class LibraryCache {
  readonly dir: string;
  private snapshot: LibrarySnapshot | null = null;
  /** What this cache has written, to not write the same again. */
  private written: Pick<LibrarySnapshot, 'albums' | 'artists' | 'playlists'> | null = null;
  /** Questions are numbered, so an old one answered late never replaces a newer answer. */
  private asked = 0;
  private answered = 0;

  constructor(
    cacheRoot: string,
    private readonly source: ContentSource,
    userId: string,
  ) {
    this.dir = join(
      cacheRoot,
      safeSegment(`${source.kind}-${source.serverId}`),
      safeSegment(userId),
    );
  }

  private get libraryFile() {
    return join(this.dir, 'library.json');
  }

  private albumFile(albumId: string) {
    return join(this.dir, 'albums', `${safeSegment(albumId)}.json`);
  }

  /** The cached snapshot, or null if nothing has been fetched yet. */
  async loadCached(): Promise<LibrarySnapshot | null> {
    if (this.snapshot) return this.snapshot;
    const read = await readJsonWithFallback(this.libraryFile, (raw) =>
      LibrarySnapshotFile.parse(raw),
    );
    this.snapshot = read ? (read.value as LibrarySnapshot) : null;
    return this.snapshot;
  }

  /** Fetch everything from the source and replace the cache. Throws NetError when offline. */
  async refresh(now: () => Date = () => new Date()): Promise<LibrarySnapshot> {
    const turn = ++this.asked;
    const [albums, artists, playlists] = await Promise.all([
      this.source.listAlbums(),
      this.source.listArtists(),
      this.source.listPlaylists(),
    ]);
    if (turn < this.answered) return this.snapshot!;
    this.answered = turn;
    const found = { albums, artists, playlists };
    const snapshot: LibrarySnapshot = { fetchedAt: now().toISOString(), ...found };
    this.snapshot = snapshot;
    // Asked every few minutes, and mostly nothing is new: spare the disk.
    if (!isDeepStrictEqual(found, this.written)) {
      await mkdir(this.dir, { recursive: true });
      await atomicWriteJson(this.libraryFile, { schema: 1, ...snapshot }, { backup: false });
      this.written = found;
    }
    return snapshot;
  }

  /**
   * Tracks for an album: fresh from the source when reachable (and cached), otherwise the
   * cached copy. Throws only if neither is available.
   */
  async albumTracks(albumId: string): Promise<{ tracks: Track[]; fromCache: boolean }> {
    try {
      const tracks = await this.source.albumTracks(albumId);
      await mkdir(join(this.dir, 'albums'), { recursive: true });
      await atomicWriteJson(
        this.albumFile(albumId),
        { schema: 1, fetchedAt: new Date().toISOString(), tracks },
        { backup: false },
      );
      return { tracks, fromCache: false };
    } catch (err) {
      const read = await readJsonWithFallback(this.albumFile(albumId), (raw) =>
        AlbumTracksFile.parse(raw),
      );
      if (read) return { tracks: read.value.tracks as Track[], fromCache: true };
      throw err;
    }
  }
}
