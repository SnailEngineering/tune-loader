import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { AlbumSummary, SearchResults, Track } from '@shared/library';
import type { AudioConverter } from '../convert/ffmpeg';
import { fold } from '../library/fold';
import { NetError } from '../net/errors';
import type { AudioRequest, ContentSource } from '../sources/contentSource';
import { bookParts, parseBookId, toBook, toTracks, type AbsFile, type AbsItem } from './book';
import type { AbsSession } from './client';

export interface AudiobookshelfDeps {
  sourceId: string;
  session: AbsSession;
  converter: AudioConverter;
  /** Originals wait here while a book is cut up: they can be hundreds of MB. */
  tempRoot: string;
}

const readOnly = () => Promise.reject(new NetError('read-only', 'Audiobooks have no playlists'));

/** The books one Audiobookshelf account can see. A book is an "album", a chapter a "track". */
export class AudiobookshelfSource implements ContentSource {
  readonly kind = 'audiobookshelf' as const;
  /** Lengths come from file headers; downloads are checked by size instead. */
  readonly exactDurations = false;
  private books: AlbumSummary[] | null = null;
  private readonly originals = new Map<string, { itemId: string; dir: Promise<string> }>();

  constructor(private readonly deps: AudiobookshelfDeps) {}

  get serverId(): string {
    return this.deps.sourceId;
  }

  async listAlbums(): Promise<AlbumSummary[]> {
    const { session } = this.deps;
    const { libraries } = await session.json<{ libraries: { id: string; mediaType: string }[] }>(
      '/api/libraries',
    );
    const lists = await Promise.all(
      libraries
        .filter((l) => l.mediaType === 'book')
        .map((l) =>
          session.json<{ results: AbsItem[] }>(
            `/api/libraries/${encodeURIComponent(l.id)}/items?limit=0&minified=1`,
          ),
        ),
    );
    const books = lists
      .flatMap((l) => l.results)
      // Without audio it is an e-book.
      .filter((i) => i.media.numTracks && !i.isMissing && !i.isInvalid)
      .map((i) => toBook(this.serverId, i))
      .sort((a, b) => a.sortName.localeCompare(b.sortName));
    this.books = books;
    return books;
  }

  listArtists() {
    return Promise.resolve([]);
  }

  listPlaylists() {
    return Promise.resolve([]);
  }

  private async item(id: string): Promise<{ item: AbsItem; part?: number }> {
    const parsed = parseBookId(id);
    if (!parsed) throw new NetError('not-found', 'Not an audiobook');
    const item = await this.deps.session.json<AbsItem>(`/api/items/${parsed.itemId}?expanded=1`);
    if (item.isMissing || !item.media.tracks?.length)
      throw new NetError('not-found', 'That book has no audio');
    return { item, part: parsed.part };
  }

  async albumTracks(albumId: string): Promise<Track[]> {
    return toTracks(this.serverId, (await this.item(albumId)).item);
  }

  async search(term: string): Promise<SearchResults> {
    const q = fold(term);
    const books = q ? (this.books ?? (await this.listAlbums())) : [];
    return {
      artists: [],
      albums: books.filter((b) => fold(`${b.name} ${b.albumArtist}`).includes(q)).slice(0, 50),
      tracks: [],
    };
  }

  fetchCover(
    itemId: string,
    _imageTag: string | undefined,
    size: number,
    opts: { signal?: AbortSignal } = {},
  ): Promise<Response> {
    const parsed = parseBookId(itemId);
    if (!parsed) return Promise.reject(new NetError('not-found', 'Not an audiobook'));
    return this.deps.session.get(
      `/api/items/${parsed.itemId}/cover?width=${size}&format=jpeg`,
      'cover',
      opts.signal,
    );
  }

  /** Download an original once; chapters of the same file share it until `release`. */
  private async original(
    itemId: string,
    file: AbsFile,
    signal?: AbortSignal,
    onBytes?: (bytes: number) => void,
  ): Promise<string> {
    const key = `${itemId}/${file.ino}`;
    let entry = this.originals.get(key);
    if (!entry) {
      const dir = (async () => {
        await mkdir(this.deps.tempRoot, { recursive: true });
        const made = await mkdtemp(join(this.deps.tempRoot, 'book-'));
        try {
          const res = await this.deps.session.get(
            `/api/items/${itemId}/file/${encodeURIComponent(file.ino)}/download`,
            'download',
            signal,
          );
          const to = createWriteStream(join(made, 'original'));
          const counted = new Transform({
            transform(chunk: Buffer, _, done) {
              onBytes?.(chunk.length);
              done(null, chunk);
            },
          });
          await pipeline(Readable.fromWeb(res.body as ReadableStream), counted, to, { signal });
          const { size } = await stat(join(made, 'original'));
          if (file.metadata.size && size !== file.metadata.size)
            throw new NetError('bad-response', 'The download was cut short');
          return made;
        } catch (err) {
          this.originals.delete(key);
          await rm(made, { recursive: true, force: true });
          throw err;
        }
      })();
      entry = { itemId, dir };
      this.originals.set(key, entry);
    }
    return join(await entry.dir, 'original');
  }

  async release(albumId: string): Promise<void> {
    const itemId = parseBookId(albumId)?.itemId;
    for (const [key, o] of [...this.originals]) {
      if (o.itemId !== itemId) continue;
      this.originals.delete(key);
      const dir = await o.dir.catch(() => null);
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  private async part(trackId: string) {
    const { item, part } = await this.item(trackId);
    const found = part === undefined ? undefined : bookParts(item)[part];
    if (!found) throw new NetError('not-found', 'That chapter is not there any more');
    return { itemId: item.id, ...found };
  }

  async fetchAudio(trackId: string, req: AudioRequest, signal?: AbortSignal): Promise<Response> {
    const { itemId, file, cut } = await this.part(trackId);
    // A book is one huge file, fetched before any chapter of it can be answered.
    req.onBytes?.(0);
    const path = await this.original(itemId, file, signal, req.onBytes);
    const mp3 =
      req.transcode || cut
        ? await this.deps.converter.toMp3(path, { bitrate: req.bitrate, signal, cut })
        : await readFile(path);
    return new Response(new Uint8Array(mp3), { headers: { 'content-type': 'audio/mpeg' } });
  }

  /** The whole original file; the player starts at the chapter (`Track.previewFrom`). */
  async fetchPreview(trackId: string, range?: string, signal?: AbortSignal): Promise<Response> {
    const { itemId, file } = await this.part(trackId);
    const path = `/api/items/${itemId}/file/${encodeURIComponent(file.ino)}`;
    return this.deps.session.get(path, 'preview', signal, range);
  }

  playlistEntries(): Promise<never> {
    return Promise.reject(new NetError('not-found', 'Audiobooks have no playlists'));
  }
  createPlaylist = readOnly;
  renamePlaylist = readOnly;
  deletePlaylist = readOnly;
  addToPlaylist = readOnly;
  removeFromPlaylist = readOnly;
  movePlaylistEntry = readOnly;
}
