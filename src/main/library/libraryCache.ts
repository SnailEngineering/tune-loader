import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type {
  AlbumSummary,
  ArtistSummary,
  PlaylistEntry,
  PlaylistSummary,
  Track,
} from '@shared/library';
import { toNetError } from '../net/errors';
import type { ContentSource } from '../sources/contentSource';
import { atomicWriteJson, readJsonWithFallback } from '../storage/atomicJson';

/**
 * Per-account library cache (PLAN §3.3, Q2): `<root>/<source>-<serverId>/<userId>/library.json`,
 * plus `albums/<albumId>.json` and `playlists/<playlistId>.json` for what is in them. Browsing
 * renders from here instantly and keeps working when the server is offline; `refresh()` replaces
 * it from the source.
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

const safeSegment = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');

export class LibraryCache {
  readonly dir: string;
  private snapshot: LibrarySnapshot | null = null;
  /** What this cache has written, to not write the same again. */
  private written: Pick<LibrarySnapshot, 'albums' | 'artists' | 'playlists'> | null = null;
  /** Questions are numbered, so an old one answered late never replaces a newer answer. */
  private asked = 0;
  private answered = 0;
  private readonly pages = new Map<string, number>();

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

  private playlistFile(playlistId: string) {
    return join(this.dir, 'playlists', `${safeSegment(playlistId)}.json`);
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
   * cached copy. Throws only if neither is available, or if the album is gone. For looking at only:
   * a load asks the source itself, so a card never changes because of an old copy.
   */
  async albumTracks(albumId: string): Promise<{ tracks: Track[]; fromCache: boolean }> {
    const { value, fromCache } = await this.keep(this.albumFile(albumId), 'tracks', () =>
      this.source.albumTracks(albumId),
    );
    return { tracks: value, fromCache };
  }

  /** The songs in a playlist, in the same way. */
  async playlistEntries(
    playlistId: string,
  ): Promise<{ entries: PlaylistEntry[]; fromCache: boolean }> {
    const { value, fromCache } = await this.keep(this.playlistFile(playlistId), 'entries', () =>
      this.source.playlistEntries(playlistId),
    );
    return { entries: value, fromCache };
  }

  /** A playlist as it is after an edit made here. */
  async savePlaylist(playlistId: string, entries: PlaylistEntry[]): Promise<void> {
    await this.save(this.playlistFile(playlistId), 'entries', entries, ++this.asked);
  }

  private async keep<T>(
    file: string,
    name: 'tracks' | 'entries',
    ask: () => Promise<T[]>,
  ): Promise<{ value: T[]; fromCache: boolean }> {
    const turn = ++this.asked;
    let value: T[];
    try {
      value = await ask();
    } catch (err) {
      // Gone, or no longer for this kid: the copy would only promise what can't be had.
      if (['not-found', 'forbidden'].includes(toNetError(err).code)) throw err;
      const read = await readJsonWithFallback(file, (raw) =>
        z.object({ schema: z.literal(1), [name]: z.array(z.any()) }).parse(raw),
      );
      if (!read) throw err;
      return { value: read.value[name] as T[], fromCache: true };
    }
    await this.save(file, name, value, turn);
    return { value, fromCache: false };
  }

  /** Not being able to keep a copy is no reason not to show the answer. */
  private async save(file: string, name: string, value: unknown[], turn: number): Promise<void> {
    if (turn < (this.pages.get(file) ?? 0)) return;
    this.pages.set(file, turn);
    try {
      await mkdir(dirname(file), { recursive: true });
      // A newer one may have come while the folder was made. Writes then go in the order asked.
      if (turn < this.pages.get(file)!) return;
      const data = { schema: 1, fetchedAt: new Date().toISOString(), [name]: value };
      await atomicWriteJson(file, data, { backup: false });
    } catch {
      // It is there next time, or not.
    }
  }
}
