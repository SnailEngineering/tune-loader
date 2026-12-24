import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AlbumSummary,
  ArtistSummary,
  PlaylistEntry,
  PlaylistSummary,
  SearchResults,
  Track,
} from '@shared/library';
import type { AudioConverter } from '../convert/ffmpeg';
import { readAll } from '../net/body';
import { NetError } from '../net/errors';
import { fetchJson, okResponse, type FetchLike } from '../net/fetch';
import { idleFetch } from '../net/idle';
import type { AudioRequest, ContentSource } from '../sources/contentSource';
import { PlexIds, toAlbum, toArtist, toPlaylist, toTrack, type PlexItem } from './mapping';
import { plexHeaders, type PlexClientInfo } from './plexTv';

export interface PlexSourceDeps {
  serverId: string;
  url: string;
  /** The kid's token for this server. */
  token: string;
  client: PlexClientInfo;
  fetch: FetchLike;
  converter: AudioConverter;
  /** Originals wait here while they are converted. */
  tempRoot: string;
}

interface Container {
  MediaContainer?: {
    totalSize?: number;
    size?: number;
    Metadata?: PlexItem[];
    Directory?: { key?: string; type?: string }[];
  };
}

const TYPE = { artist: 8, album: 9, track: 10 } as const;
const PAGE = 500;
/** Songs per request when editing playlists: they go in the URL. */
const URI_BATCH = 100;

/** A Plex server's music through one kid's account. */
export class PlexSource implements ContentSource {
  readonly kind = 'plex' as const;
  private readonly ids: PlexIds;

  constructor(private readonly deps: PlexSourceDeps) {
    this.ids = new PlexIds(deps.serverId);
  }

  get serverId(): string {
    return this.deps.serverId;
  }

  private url(path: string, query: Record<string, string | number> = {}): URL {
    const url = new URL(`${this.deps.url}${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    return url;
  }

  private async call(
    path: string,
    query: Record<string, string | number> = {},
    method = 'GET',
  ): Promise<NonNullable<Container['MediaContainer']>> {
    const res = await fetchJson<Container>(this.deps.fetch, this.url(path, query), 'Plex', {
      method,
      headers: plexHeaders(this.deps.client, this.deps.token),
    });
    return res?.MediaContainer ?? {};
  }

  private get(url: URL, what: string, signal?: AbortSignal, range?: string): Promise<Response> {
    const headers = plexHeaders(this.deps.client, this.deps.token);
    headers['Accept'] = '*/*';
    if (range) headers['Range'] = range;
    return okResponse(idleFetch(this.deps.fetch), url, what, { headers, signal });
  }

  private key(id: string): string {
    const key = this.ids.unwrap(id);
    if (!key) throw new NetError('not-found', 'Not an item on this Plex server');
    return key;
  }

  private async sections(): Promise<string[]> {
    return ((await this.call('/library/sections')).Directory ?? [])
      .filter((d) => d.type === 'artist' && d.key)
      .map((d) => d.key!);
  }

  private async all(path: string, query: Record<string, string | number>): Promise<PlexItem[]> {
    const out: PlexItem[] = [];
    for (;;) {
      const page = await this.call(path, {
        ...query,
        'X-Plex-Container-Start': out.length,
        'X-Plex-Container-Size': PAGE,
      });
      out.push(...(page.Metadata ?? []));
      if (!page.Metadata?.length || out.length >= (page.totalSize ?? 0)) return out;
    }
  }

  /** Items of one type from every music library this account can see. */
  private async everywhere(
    type: number,
    query: Record<string, string | number> = {},
  ): Promise<PlexItem[]> {
    const lists = await Promise.all(
      (await this.sections()).map((s) =>
        this.all(`/library/sections/${s}/all`, { type, sort: 'titleSort', ...query }),
      ),
    );
    return lists.flat();
  }

  async listAlbums(): Promise<AlbumSummary[]> {
    const items = await this.everywhere(TYPE.album, { includeGuids: 1 });
    return items.map((i) => toAlbum(this.ids, i));
  }

  async listArtists(): Promise<ArtistSummary[]> {
    return (await this.everywhere(TYPE.artist)).map((i) => toArtist(this.ids, i));
  }

  async albumTracks(albumId: string): Promise<Track[]> {
    const items = await this.all(`/library/metadata/${this.key(albumId)}/children`, {});
    return items
      .filter((i) => i.type === 'track')
      .map((i) => toTrack(this.ids, i))
      .sort(
        (a, b) =>
          (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0),
      );
  }

  async search(term: string): Promise<SearchResults> {
    const title = term.trim();
    if (!title) return { artists: [], albums: [], tracks: [] };
    const [artists, albums, tracks] = await Promise.all(
      [TYPE.artist, TYPE.album, TYPE.track].map((t) => this.everywhere(t, { title })),
    );
    return {
      artists: artists!.slice(0, 50).map((i) => toArtist(this.ids, i)),
      albums: albums!.slice(0, 50).map((i) => toAlbum(this.ids, i)),
      tracks: tracks!.slice(0, 50).map((i) => toTrack(this.ids, i)),
    };
  }

  // ---- Playlists, always as the kid ----

  async listPlaylists(): Promise<PlaylistSummary[]> {
    const items = await this.all('/playlists', { playlistType: 'audio' });
    return items.map((i) => toPlaylist(this.ids, i));
  }

  async playlistEntries(playlistId: string): Promise<PlaylistEntry[]> {
    const items = await this.all(`/playlists/${this.key(playlistId)}/items`, {});
    return items
      .filter((i) => i.type === 'track')
      .map((i) => ({
        // Smart playlists have no entry IDs; they can't be edited anyway.
        entryId: String(i.playlistItemID ?? i.ratingKey),
        track: toTrack(this.ids, i),
      }));
  }

  private uri(keys: string[]): string {
    const path = `com.plexapp.plugins.library/library/metadata/${keys.join(',')}`;
    return `server://${this.serverId}/${path}`;
  }

  private async editable(playlistId: string): Promise<string> {
    const key = this.key(playlistId);
    const [playlist] = (await this.call(`/playlists/${key}`)).Metadata ?? [];
    if (playlist?.smart) throw new NetError('read-only', 'Smart playlists fill themselves');
    return key;
  }

  async createPlaylist(name: string, trackIds: string[] = []): Promise<string> {
    const keys = [...new Set(trackIds)].map((id) => this.key(id));
    // Plex refuses to make an empty playlist: make it with any song, then take that out.
    let first = keys.slice(0, URI_BATCH);
    if (!keys.length) {
      for (const s of await this.sections()) {
        const one = await this.call(`/library/sections/${s}/all`, {
          type: TYPE.track,
          'X-Plex-Container-Start': 0,
          'X-Plex-Container-Size': 1,
        });
        first = (one.Metadata ?? []).map((i) => i.ratingKey!).slice(0, 1);
        if (first.length) break;
      }
      if (!first.length) throw new NetError('not-found', 'There is no music to make a playlist of');
    }
    const made = await this.call(
      '/playlists',
      { type: 'audio', title: name, smart: 0, uri: this.uri(first) },
      'POST',
    );
    const id = this.ids.wrap(made.Metadata?.[0]?.ratingKey);
    if (!keys.length)
      await this.removeFromPlaylist(
        id,
        (await this.playlistEntries(id)).map((e) => e.entryId),
      );
    else await this.append(this.key(id), keys.slice(URI_BATCH));
    return id;
  }

  private async append(playlistKey: string, keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += URI_BATCH)
      await this.call(
        `/playlists/${playlistKey}/items`,
        { uri: this.uri(keys.slice(i, i + URI_BATCH)) },
        'PUT',
      );
  }

  async renamePlaylist(playlistId: string, name: string): Promise<void> {
    await this.call(`/playlists/${await this.editable(playlistId)}`, { title: name }, 'PUT');
  }

  async deletePlaylist(playlistId: string): Promise<void> {
    await this.call(`/playlists/${await this.editable(playlistId)}`, {}, 'DELETE');
  }

  async addToPlaylist(playlistId: string, trackIds: string[]): Promise<string[]> {
    const key = await this.editable(playlistId);
    const have = new Set((await this.playlistEntries(playlistId)).map((e) => e.track.id));
    const added = [...new Set(trackIds)].filter((id) => !have.has(id));
    await this.append(
      key,
      added.map((id) => this.key(id)),
    );
    return added;
  }

  async removeFromPlaylist(playlistId: string, entryIds: string[]): Promise<void> {
    const key = await this.editable(playlistId);
    for (const id of entryIds)
      await this.call(`/playlists/${key}/items/${encodeURIComponent(id)}`, {}, 'DELETE');
  }

  async movePlaylistEntry(playlistId: string, entryId: string, newIndex: number): Promise<void> {
    const key = await this.editable(playlistId);
    const others = (await this.playlistEntries(playlistId)).filter((e) => e.entryId !== entryId);
    // Plex wants the entry to go after; none means first.
    const after = newIndex > 0 ? others[Math.min(newIndex, others.length) - 1] : undefined;
    await this.call(
      `/playlists/${key}/items/${encodeURIComponent(entryId)}/move`,
      after ? { after: after.entryId } : {},
      'PUT',
    );
  }

  // ---- Files ----

  async fetchCover(
    itemId: string,
    imageTag: string | undefined,
    size: number,
    opts: { quality?: number; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const key = this.key(itemId);
    const playlist = /^p(\d+)$/.exec(imageTag ?? '')?.[1];
    const url = playlist
      ? `/playlists/${key}/composite/${playlist}`
      : `/library/metadata/${key}/thumb${/^\d+$/.test(imageTag ?? '') ? `/${imageTag}` : ''}`;
    return this.get(
      this.url('/photo/:/transcode', {
        width: size,
        height: size,
        minSize: 1,
        upscale: 0,
        format: 'jpeg',
        quality: opts.quality ?? 85,
        url,
      }),
      'cover',
      opts.signal,
    );
  }

  /** The original file's address and size, asked for fresh: it changes when the file does. */
  private async part(trackId: string): Promise<{ path: string; size?: number; ext: string }> {
    const [item] = (await this.call(`/library/metadata/${this.key(trackId)}`)).Metadata ?? [];
    const part = item?.Media?.[0]?.Part?.[0];
    if (!part?.key?.startsWith('/')) throw new NetError('not-found', 'That song has no file');
    return { path: part.key, size: part.size, ext: part.container ?? 'audio' };
  }

  async fetchAudio(trackId: string, req: AudioRequest, signal?: AbortSignal): Promise<Response> {
    const part = await this.part(trackId);
    // `download=1` makes the server apply this account's download permission.
    const res = await this.get(this.url(part.path, { download: 1 }), 'download', signal);
    if (!req.transcode) return res;
    req.onBytes?.(0);
    const original = await readAll(res, req.onBytes);
    if (part.size && original.length !== part.size)
      throw new NetError('bad-response', 'The download was cut short');
    await mkdir(this.deps.tempRoot, { recursive: true });
    const dir = await mkdtemp(join(this.deps.tempRoot, 'plex-'));
    try {
      const file = join(dir, `song.${part.ext.replace(/[^a-z0-9]/gi, '')}`);
      await writeFile(file, original);
      const mp3 = await this.deps.converter.toMp3(file, { bitrate: req.bitrate, signal });
      return new Response(new Uint8Array(mp3), { headers: { 'content-type': 'audio/mpeg' } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async fetchPreview(trackId: string, range?: string, signal?: AbortSignal): Promise<Response> {
    const part = await this.part(trackId);
    return this.get(this.url(part.path), 'preview', signal, range);
  }

  /** Does the server let this account download? Checked with one byte of one song. */
  async canDownload(): Promise<boolean> {
    for (const s of await this.sections()) {
      const page = await this.call(`/library/sections/${s}/all`, {
        type: TYPE.track,
        'X-Plex-Container-Start': 0,
        'X-Plex-Container-Size': 1,
      });
      const path = page.Metadata?.[0]?.Media?.[0]?.Part?.[0]?.key;
      if (!path) continue;
      try {
        const url = this.url(path, { download: 1 });
        const res = await this.get(url, 'download check', undefined, 'bytes=0-0');
        await res.body?.cancel();
        return true;
      } catch (err) {
        if (err instanceof NetError && ['forbidden', 'unauthorized'].includes(err.code))
          return false;
        throw err;
      }
    }
    return true;
  }
}
