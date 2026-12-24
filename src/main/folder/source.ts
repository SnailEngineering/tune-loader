import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { Readable } from 'node:stream';
import type {
  AlbumSummary,
  ArtistSummary,
  PlaylistEntry,
  PlaylistSummary,
  SearchResults,
  Track,
} from '@shared/library';
import type { AudioConverter } from '../convert/ffmpeg';
import type { CoverFinder, ImageEncoder } from '../library/coverFinder';
import { fold } from '../library/fold';
import { NetError } from '../net/errors';
import { idleBody, IDLE_MS } from '../net/idle';
import type { AudioRequest, ContentSource } from '../sources/contentSource';
import { buildCatalog, type Catalog } from './catalog';
import { inFolders, type FolderIndex } from './index';
import { readM3u, type PlaylistStore } from './playlists';
import { AUDIO_TYPES, extension, readEmbeddedCover } from './tags';

export interface FolderSourceDeps {
  sourceId: string;
  index: FolderIndex;
  /** Top folders this kid may see; empty = all. */
  folders: string[];
  playlists: PlaylistStore;
  converter: AudioConverter;
  encodeImage: ImageEncoder;
  covers?: CoverFinder;
}

const MAX_RESULTS = 50;

/** A plain music folder, on this computer or a connected network drive, as one kid sees it. */
export class FolderSource implements ContentSource {
  readonly kind = 'folder' as const;
  /** Some files don't say how long they are, so lengths can be estimates. */
  readonly exactDurations = false;
  private built: { version: number; catalog: Catalog } | null = null;

  constructor(private readonly deps: FolderSourceDeps) {}

  get serverId(): string {
    return this.deps.sourceId;
  }

  private view(): Catalog {
    const { index, sourceId, folders } = this.deps;
    if (this.built?.version !== index.version)
      this.built = {
        version: index.version,
        catalog: buildCatalog(sourceId, index.contents, folders),
      };
    return this.built!.catalog;
  }

  private async scanned(): Promise<Catalog> {
    await this.deps.index.scan(this.deps.folders);
    return this.view();
  }

  private async ready(): Promise<Catalog> {
    await this.deps.index.ready(this.deps.folders);
    return this.view();
  }

  async listAlbums(): Promise<AlbumSummary[]> {
    return (await this.scanned()).albums;
  }

  async listArtists(): Promise<ArtistSummary[]> {
    return (await this.scanned()).artists;
  }

  async albumTracks(albumId: string): Promise<Track[]> {
    const tracks = (await this.ready()).albumTracks.get(albumId);
    if (!tracks) throw new NetError('not-found', 'That album is not in the folder any more');
    return tracks;
  }

  async search(term: string): Promise<SearchResults> {
    const q = fold(term.trim());
    if (!q) return { artists: [], albums: [], tracks: [] };
    const c = await this.ready();
    const hit = (...texts: string[]) => texts.some((t) => fold(t).includes(q));
    return {
      artists: c.artists.filter((a) => hit(a.name)).slice(0, MAX_RESULTS),
      albums: c.albums.filter((a) => hit(a.name, a.albumArtist)).slice(0, MAX_RESULTS),
      tracks: [...c.tracks.values()]
        .map((t) => t.track)
        .filter((t) => hit(t.name, ...t.artists))
        .slice(0, MAX_RESULTS),
    };
  }

  // ---- Playlists: the kid's own (editable) and .m3u files in the folder (read-only) ----

  private m3uId(rel: string): string {
    const path = rel.normalize('NFC');
    return `m3u-${createHash('sha256').update(path).digest('hex').slice(0, 32)}`;
  }

  private m3uFiles(): string[] {
    return this.deps.index.contents.playlists
      .filter((rel) => inFolders(rel, this.deps.folders))
      .sort();
  }

  private async m3uTracks(rel: string, c: Catalog): Promise<Track[]> {
    const { index } = this.deps;
    const paths = await readM3u(index.abs(rel), rel, index.root).catch(() => []);
    return paths.map((p) => c.byPath.get(p)).filter((t): t is Track => !!t);
  }

  async listPlaylists(): Promise<PlaylistSummary[]> {
    const c = await this.scanned();
    const summary = (id: string, name: string, tracks: Track[], readOnly?: true) => {
      const albumId = tracks.find((t) => c.covers.has(t.albumId))?.albumId;
      return {
        source: this.kind,
        serverId: this.serverId,
        id,
        name,
        trackCount: tracks.length,
        durationMs: tracks.reduce((n, t) => n + t.durationMs, 0),
        imageTag: c.albums.find((a) => a.id === albumId)?.imageTag,
        readOnly,
      };
    };
    const own = (await this.deps.playlists.list()).map((p) =>
      summary(p.id, p.name, this.known(p.trackIds, c)),
    );
    const files = await Promise.all(
      this.m3uFiles().map(async (rel) =>
        summary(this.m3uId(rel), basename(rel, extname(rel)), await this.m3uTracks(rel, c), true),
      ),
    );
    // A file with nothing this kid can see is not worth showing.
    return [...own, ...files.filter((p) => p.trackCount > 0)];
  }

  private known(ids: string[], c: Catalog): Track[] {
    return ids.map((id) => c.tracks.get(id)?.track).filter((t): t is Track => !!t);
  }

  private async playlistTracks(id: string, c: Catalog): Promise<Track[]> {
    const own = (await this.deps.playlists.list()).find((p) => p.id === id);
    if (own) return this.known(own.trackIds, c);
    const rel = this.m3uFiles().find((r) => this.m3uId(r) === id);
    if (!rel) throw new NetError('not-found', 'No such playlist');
    const seen = new Set<string>();
    return (await this.m3uTracks(rel, c)).filter((t) => !seen.has(t.id) && !!seen.add(t.id));
  }

  async hiddenInPlaylist(playlistId: string): Promise<string[]> {
    const { index, sourceId, folders } = this.deps;
    if (!folders.length) return [];
    // All of it, not just this kid's folders: a song that has really gone is another matter.
    await index.scan([]);
    const all = buildCatalog(sourceId, index.contents, []);
    const mine = this.view();
    const own = (await this.deps.playlists.list()).find((p) => p.id === playlistId);
    if (own) return own.trackIds.filter((id) => all.tracks.has(id) && !mine.tracks.has(id));
    const rel = this.m3uFiles().find((r) => this.m3uId(r) === playlistId);
    if (!rel) return [];
    const paths = await readM3u(index.abs(rel), rel, index.root).catch(() => []);
    return paths.flatMap((p) => (mine.byPath.has(p) ? [] : (all.byPath.get(p)?.id ?? [])));
  }

  async playlistEntries(playlistId: string): Promise<PlaylistEntry[]> {
    const tracks = await this.playlistTracks(playlistId, await this.ready());
    return tracks.map((track) => ({ entryId: track.id, track }));
  }

  private editable(id: string): void {
    if (id.startsWith('m3u-')) throw new NetError('read-only', 'Playlist files are not changed');
  }

  async createPlaylist(name: string, trackIds: string[] = []): Promise<string> {
    return this.deps.playlists.create(name, trackIds);
  }

  async renamePlaylist(id: string, name: string): Promise<void> {
    this.editable(id);
    await this.deps.playlists.update(id, (p) => void (p.name = name));
  }

  async deletePlaylist(id: string): Promise<void> {
    this.editable(id);
    await this.deps.playlists.remove(id);
  }

  async addToPlaylist(id: string, trackIds: string[]): Promise<string[]> {
    this.editable(id);
    let added: string[] = [];
    await this.deps.playlists.update(id, (p) => {
      added = [...new Set(trackIds)].filter((t) => !p.trackIds.includes(t));
      p.trackIds.push(...added);
    });
    return added;
  }

  async removeFromPlaylist(id: string, entryIds: string[]): Promise<void> {
    this.editable(id);
    await this.deps.playlists.update(id, (p) => {
      p.trackIds = p.trackIds.filter((t) => !entryIds.includes(t));
    });
  }

  async movePlaylistEntry(id: string, entryId: string, newIndex: number): Promise<void> {
    this.editable(id);
    const c = await this.ready();
    await this.deps.playlists.update(id, (p) => {
      if (!p.trackIds.includes(entryId)) return;
      const rest = p.trackIds.filter((t) => t !== entryId);
      // `newIndex` counts the songs the kid sees; songs missing right now keep their place.
      const before = rest.filter((t) => c.tracks.has(t))[newIndex];
      rest.splice(before ? rest.indexOf(before) : rest.length, 0, entryId);
      p.trackIds = rest;
    });
  }

  // ---- Files ----

  async fetchCover(
    itemId: string,
    _imageTag: string | undefined,
    size: number,
    opts: { quality?: number; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const c = await this.ready();
    let ref = c.covers.get(itemId);
    if (!ref && /^(pl|m3u)-/.test(itemId)) {
      const tracks = await this.playlistTracks(itemId, c);
      const albumId = tracks.find((t) => c.covers.has(t.albumId))?.albumId;
      ref = albumId ? c.covers.get(albumId) : undefined;
    }
    const quality = opts.quality ?? 85;
    let jpeg: Buffer | null = null;
    if (ref?.kind === 'online')
      jpeg =
        (await this.deps.covers?.find(ref.album.musicBrainz, size, quality, opts.signal)) ?? null;
    else if (ref) {
      const abs = this.deps.index.abs(ref.rel);
      const original = await (ref.kind === 'file' ? readFile(abs) : readEmbeddedCover(abs)).catch(
        () => null,
      );
      jpeg = original && this.deps.encodeImage(original, size, quality);
    }
    if (!jpeg) throw new NetError('not-found', 'No cover');
    return new Response(new Uint8Array(jpeg), { headers: { 'content-type': 'image/jpeg' } });
  }

  private async path(trackId: string): Promise<string> {
    const t = (await this.ready()).tracks.get(trackId);
    if (!t) throw new NetError('not-found', 'That song is not in the folder any more');
    return this.deps.index.abs(t.rel);
  }

  /** Tell "this song is gone" from "the whole drive is gone". */
  private async fileGone(err: unknown): Promise<never> {
    if (err instanceof NetError) throw err;
    await this.deps.index.assertOnline();
    throw new NetError('not-found', `Can't read that song (${(err as { code?: string }).code})`);
  }

  async fetchAudio(trackId: string, req: AudioRequest, signal?: AbortSignal): Promise<Response> {
    const abs = await this.path(trackId);
    try {
      const { size } = await stat(abs);
      if (req.transcode) {
        const mp3 = await this.deps.converter.toMp3(abs, { bitrate: req.bitrate, signal });
        return new Response(new Uint8Array(mp3), { headers: { 'content-type': 'audio/mpeg' } });
      }
      // Read as a stream: a network folder can stop answering half way.
      const file = createReadStream(abs, { signal });
      const body = idleBody(
        Readable.toWeb(file) as ReadableStream<Uint8Array>,
        IDLE_MS,
        () => file.destroy(),
        signal,
      );
      const bytes = Buffer.from(await new Response(body).arrayBuffer());
      if (bytes.length !== size) throw new NetError('bad-response', 'The song was cut short');
      return new Response(new Uint8Array(bytes), {
        headers: { 'content-type': AUDIO_TYPES[extension(abs)] ?? 'application/octet-stream' },
      });
    } catch (err) {
      signal?.throwIfAborted();
      return this.fileGone(err);
    }
  }

  async fetchPreview(trackId: string, range?: string, signal?: AbortSignal): Promise<Response> {
    const abs = await this.path(trackId);
    const st = await stat(abs).catch((err: unknown) => this.fileGone(err));
    return fileResponse(abs, st.size, range, signal);
  }
}

/** Stream a local file, honouring a single `bytes=` range. */
export function fileResponse(
  abs: string,
  size: number,
  range?: string,
  signal?: AbortSignal,
): Response {
  const headers: Record<string, string> = {
    'content-type': AUDIO_TYPES[extension(abs)] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
  };
  let start = 0;
  let end = size - 1;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? '');
  const partial = !!m && !!(m[1] || m[2]);
  if (partial) {
    if (m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(end, Number(m[2]));
    } else start = Math.max(0, size - Number(m[2]));
    if (start > end)
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['content-length'] = String(Math.max(0, end - start + 1));
  if (!size) return new Response(null, { status: 200, headers });
  const stream = createReadStream(abs, { start, end, signal });
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    status: partial ? 206 : 200,
    headers,
  });
}
