import { Jellyfin, type Api } from '@jellyfin/sdk';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/base-item-kind';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { ItemFields } from '@jellyfin/sdk/lib/generated-client/models/item-fields';
import { ItemSortBy } from '@jellyfin/sdk/lib/generated-client/models/item-sort-by';
import { MediaType } from '@jellyfin/sdk/lib/generated-client/models/media-type';
import { getArtistApi } from '@jellyfin/sdk/lib/utils/api/artist-api';
import { getAuthenticationApi } from '@jellyfin/sdk/lib/utils/api/authentication-api';
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/library-api';
import { getPlaylistApi } from '@jellyfin/sdk/lib/utils/api/playlist-api';
import { getSystemApi } from '@jellyfin/sdk/lib/utils/api/system-api';
import { getUserApi } from '@jellyfin/sdk/lib/utils/api/user-api';
import { getUserViewApi } from '@jellyfin/sdk/lib/utils/api/user-view-api';
import axios, { type AxiosInstance } from 'axios';
import type {
  AlbumSummary,
  ArtistSummary,
  PlaylistEntry,
  PlaylistSummary,
  SearchResults,
  Track,
} from '@shared/library';
import type { AudioRequest, ContentSource } from '../sources/contentSource';
import { NetError, toNetError } from '../net/errors';
import { isSupportedJellyfin, MIN_JELLYFIN_VERSION } from '../net/versions';
import { toAlbum, toArtist, toPlaylist, toTrack } from './mapping';

/**
 * Thin, typed wrapper over @jellyfin/sdk (generated from Jellyfin 12.3 OpenAPI).
 * All HTTP goes through an injected `fetch`: Electron `net.fetch` in the app (OS/NSS trust
 * store, PLAN Q3), plain `fetch` in tests. Only the modern Authorization header is used (Q1).
 */

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  serverUrl: string;
  fetch: FetchLike;
  deviceId: string;
  deviceName: string;
  appVersion: string;
  timeoutMs?: number;
}

export interface PublicServerInfo {
  id: string;
  name: string;
  version: string;
}

export interface SignedInUser {
  userId: string;
  userName: string;
  accessToken: string;
}

export interface AccountPolicy {
  isAdministrator: boolean;
  canDownload: boolean;
  canTranscodeAudio: boolean;
}

const BROWSE_FIELDS = [
  ItemFields.ProviderIds,
  ItemFields.SortName,
  ItemFields.DateCreated,
  ItemFields.ChildCount,
  ItemFields.Genres,
];
const TRACK_FIELDS = [...BROWSE_FIELDS, ItemFields.MediaSources];
const PAGE = 500;

export function normalizeServerUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '');
  const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  return url.toString().replace(/\/+$/, '');
}

function createAxios(fetchImpl: FetchLike, timeoutMs: number): AxiosInstance {
  return axios.create({ adapter: 'fetch', env: { fetch: fetchImpl }, timeout: timeoutMs });
}

async function call<T>(fn: () => Promise<{ data: T }>): Promise<T> {
  try {
    return (await fn()).data;
  } catch (err) {
    throw toNetError(err);
  }
}

export class JellyfinServer {
  readonly serverUrl: string;
  private readonly jellyfin: Jellyfin;
  private readonly http: AxiosInstance;

  constructor(private readonly options: ClientOptions) {
    this.serverUrl = normalizeServerUrl(options.serverUrl);
    this.jellyfin = new Jellyfin({
      clientInfo: { name: 'Tune Loader', version: options.appVersion },
      deviceInfo: { name: options.deviceName, id: options.deviceId },
    });
    this.http = createAxios(options.fetch, options.timeoutMs ?? 30_000);
  }

  api(accessToken?: string): Api {
    return this.jellyfin.createApi(this.serverUrl, accessToken, this.http);
  }

  /** GET /System/Info/Public plus the 12.0 minimum-version gate (PLAN Q1). */
  async publicInfo(): Promise<PublicServerInfo> {
    const info = await call(() => getSystemApi(this.api()).getPublicSystemInfo());
    const version = info.Version ?? '0';
    if (!info.Id) throw new NetError('bad-response', 'Server did not report an ID');
    if (!isSupportedJellyfin(version)) {
      throw new NetError(
        'server-too-old',
        `Jellyfin ${version} is older than ${MIN_JELLYFIN_VERSION}`,
      );
    }
    return { id: info.Id, name: info.ServerName ?? 'Jellyfin', version };
  }

  async signInWithPassword(userName: string, password: string): Promise<SignedInUser> {
    const result = await call(() =>
      getAuthenticationApi(this.api()).authenticateUserByName({
        authenticateUserByName: { Username: userName, Pw: password },
      }),
    );
    return toSignedIn(result);
  }

  /** POST /QuickConnect/Initiate (the GET variant was removed in 12.0). */
  async quickConnectStart(): Promise<{ code: string; secret: string }> {
    const r = await call(() => getAuthenticationApi(this.api()).initiateQuickConnect());
    if (!r.Code || !r.Secret)
      throw new NetError('bad-response', 'Quick Connect did not return a code');
    return { code: r.Code, secret: r.Secret };
  }

  async quickConnectApproved(secret: string): Promise<boolean> {
    const r = await call(() => getAuthenticationApi(this.api()).getQuickConnectState({ secret }));
    return r.Authenticated === true;
  }

  async quickConnectFinish(secret: string): Promise<SignedInUser> {
    const result = await call(() =>
      getAuthenticationApi(this.api()).authenticateWithQuickConnect({
        quickConnectDto: { Secret: secret },
      }),
    );
    return toSignedIn(result);
  }

  /** A browsing session for one kid's account. */
  forUser(serverId: string, user: Pick<SignedInUser, 'userId' | 'accessToken'>): JellyfinSource {
    return new JellyfinSource(
      serverId,
      user.userId,
      this.api(user.accessToken),
      this.options.fetch,
    );
  }
}

function toSignedIn(result: {
  AccessToken?: string | null;
  User?: { Id?: string; Name?: string | null } | null;
}): SignedInUser {
  if (!result.AccessToken || !result.User?.Id)
    throw new NetError('bad-response', 'Sign-in returned no token');
  return {
    userId: result.User.Id,
    userName: result.User.Name ?? '',
    accessToken: result.AccessToken,
  };
}

export class JellyfinSource implements ContentSource {
  readonly kind = 'jellyfin' as const;

  constructor(
    readonly serverId: string,
    readonly userId: string,
    private readonly api: Api,
    private readonly fetchImpl: FetchLike,
  ) {}

  /** GET /Users/Me policy check for the setup wizard (PLAN Phase 1 "Policy check"). */
  async policy(): Promise<AccountPolicy> {
    const me = await call(() => getUserApi(this.api).getCurrentUser());
    return {
      isAdministrator: me.Policy?.IsAdministrator === true,
      canDownload: me.Policy?.EnableContentDownloading === true,
      canTranscodeAudio: me.Policy?.EnableAudioPlaybackTranscoding === true,
    };
  }

  /** IDs of the music libraries this account can see (PLAN Q8/Q10: audio only, server decides). */
  async musicLibraryIds(): Promise<string[]> {
    const views = await call(() => getUserViewApi(this.api).getUserViews({ userId: this.userId }));
    return (views.Items ?? [])
      .filter((v) => v.CollectionType === 'music' && v.Id)
      .map((v) => v.Id!);
  }

  private async allItems(
    params: Parameters<ReturnType<typeof getLibraryApi>['getItems']>[0],
  ): Promise<BaseItemDto[]> {
    const out: BaseItemDto[] = [];
    for (let start = 0; ; start += PAGE) {
      const page = await call(() =>
        getLibraryApi(this.api).getItems({
          userId: this.userId,
          startIndex: start,
          limit: PAGE,
          ...params,
        }),
      );
      out.push(...(page.Items ?? []));
      if (!page.Items?.length || out.length >= (page.TotalRecordCount ?? 0)) return out;
    }
  }

  async listAlbums(): Promise<AlbumSummary[]> {
    const items = await this.allItems({
      recursive: true,
      includeItemTypes: [BaseItemKind.MusicAlbum],
      sortBy: [ItemSortBy.SortName],
      fields: BROWSE_FIELDS,
      enableImageTypes: ['Primary'],
      imageTypeLimit: 1,
    });
    return items.map((i) => toAlbum(this.serverId, i));
  }

  async listArtists(): Promise<ArtistSummary[]> {
    const out: BaseItemDto[] = [];
    for (let start = 0; ; start += PAGE) {
      const page = await call(() =>
        getArtistApi(this.api).getAlbumArtists({
          userId: this.userId,
          startIndex: start,
          limit: PAGE,
          sortBy: [ItemSortBy.SortName],
          fields: [ItemFields.ProviderIds, ItemFields.SortName],
        }),
      );
      out.push(...(page.Items ?? []));
      if (!page.Items?.length || out.length >= (page.TotalRecordCount ?? 0)) break;
    }
    return out.map((i) => toArtist(this.serverId, i));
  }

  async albumTracks(albumId: string): Promise<Track[]> {
    const items = await this.allItems({
      parentId: albumId,
      includeItemTypes: [BaseItemKind.Audio],
      sortBy: [ItemSortBy.ParentIndexNumber, ItemSortBy.IndexNumber, ItemSortBy.SortName],
      fields: TRACK_FIELDS,
    });
    return items.map((i) => toTrack(this.serverId, i));
  }

  async listPlaylists(): Promise<PlaylistSummary[]> {
    const items = await this.allItems({
      recursive: true,
      includeItemTypes: [BaseItemKind.Playlist],
      sortBy: [ItemSortBy.SortName],
      fields: [ItemFields.ChildCount, ItemFields.SortName],
    });
    return items.map((i) => toPlaylist(this.serverId, i));
  }

  async playlistEntries(playlistId: string): Promise<PlaylistEntry[]> {
    const page = await call(() =>
      getPlaylistApi(this.api).getPlaylistItems({
        playlistId,
        userId: this.userId,
        fields: TRACK_FIELDS,
      }),
    );
    return (page.Items ?? []).map((i) => ({
      entryId: i.PlaylistItemId ?? i.Id ?? '',
      track: toTrack(this.serverId, i),
    }));
  }

  // ---- Playlist editing (PLAN Phase 4 "Playlist service"), always with the kid's own token ----

  /** Create a private audio playlist owned by this kid. Returns its id. */
  async createPlaylist(name: string, trackIds: string[] = []): Promise<string> {
    const res = await call(() =>
      getPlaylistApi(this.api).createPlaylist({
        createPlaylistDto: {
          Name: name,
          Ids: trackIds,
          UserId: this.userId,
          MediaType: MediaType.Audio,
          IsPublic: false,
        },
      }),
    );
    if (!res.Id) throw new NetError('bad-response', 'Playlist created without an id');
    return res.Id;
  }

  async renamePlaylist(playlistId: string, name: string): Promise<void> {
    await call(() =>
      getPlaylistApi(this.api).updatePlaylist({ playlistId, updatePlaylistDto: { Name: name } }),
    );
  }

  async deletePlaylist(playlistId: string): Promise<void> {
    await call(() => getLibraryApi(this.api).deleteItem({ itemId: playlistId }));
  }

  /**
   * Append tracks, skipping ones already in the playlist (and repeats). Jellyfin 12.4 would add
   * duplicates, but its entry ids equal track ids, so a duplicate could never be removed alone.
   * Returns the ids actually added.
   */
  async addToPlaylist(playlistId: string, trackIds: string[]): Promise<string[]> {
    const have = new Set((await this.playlistEntries(playlistId)).map((e) => e.track.id));
    const ids = [...new Set(trackIds)].filter((id) => !have.has(id));
    if (!ids.length) return [];
    await call(() =>
      getPlaylistApi(this.api).addItemToPlaylist({ playlistId, ids, userId: this.userId }),
    );
    return ids;
  }

  async removeFromPlaylist(playlistId: string, entryIds: string[]): Promise<void> {
    if (!entryIds.length) return;
    await call(() => getPlaylistApi(this.api).removeItemFromPlaylist({ playlistId, entryIds }));
  }

  async movePlaylistEntry(playlistId: string, entryId: string, newIndex: number): Promise<void> {
    await call(() => getPlaylistApi(this.api).moveItem({ playlistId, itemId: entryId, newIndex }));
  }

  async search(term: string): Promise<SearchResults> {
    const q = term.trim();
    if (!q) return { artists: [], albums: [], tracks: [] };
    const common = { recursive: true, searchTerm: q, limit: 50, startIndex: 0 } as const;
    const [albums, tracks, artists] = await Promise.all([
      call(() =>
        getLibraryApi(this.api).getItems({
          userId: this.userId,
          ...common,
          includeItemTypes: [BaseItemKind.MusicAlbum],
          fields: BROWSE_FIELDS,
        }),
      ),
      call(() =>
        getLibraryApi(this.api).getItems({
          userId: this.userId,
          ...common,
          includeItemTypes: [BaseItemKind.Audio],
          fields: TRACK_FIELDS,
        }),
      ),
      call(() =>
        getArtistApi(this.api).getAlbumArtists({
          userId: this.userId,
          searchTerm: q,
          limit: 50,
          fields: [ItemFields.SortName],
        }),
      ),
    ]);
    return {
      albums: (albums.Items ?? []).map((i) => toAlbum(this.serverId, i)),
      tracks: (tracks.Items ?? []).map((i) => toTrack(this.serverId, i)),
      artists: (artists.Items ?? []).map((i) => toArtist(this.serverId, i)),
    };
  }

  async fetchCover(
    itemId: string,
    imageTag: string | undefined,
    size: number,
    opts: { jpeg?: boolean; quality?: number; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const url = new URL(`${this.api.basePath}/Items/${encodeURIComponent(itemId)}/Images/Primary`);
    url.searchParams.set('fillWidth', String(size));
    url.searchParams.set('fillHeight', String(size));
    url.searchParams.set('quality', String(opts.quality ?? 85));
    if (opts.jpeg) url.searchParams.set('format', 'Jpg');
    if (imageTag) url.searchParams.set('tag', imageTag);
    return this.authedGet(url, 'cover', opts.signal);
  }

  /**
   * Original file via /Items/{id}/Download, or an MP3 transcode via /Audio/{id}/stream.mp3
   * (PLAN §3.2). Transcodes have no reliable Content-Length.
   */
  async fetchAudio(trackId: string, req: AudioRequest, signal?: AbortSignal): Promise<Response> {
    const id = encodeURIComponent(trackId);
    if (!req.transcode)
      return this.authedGet(
        new URL(`${this.api.basePath}/Items/${id}/Download`),
        'download',
        signal,
      );
    const url = new URL(`${this.api.basePath}/Audio/${id}/stream.mp3`);
    url.searchParams.set('static', 'false');
    url.searchParams.set('audioCodec', 'mp3');
    url.searchParams.set('audioBitRate', String(req.bitrate ?? 320_000));
    url.searchParams.set('audioSampleRate', '44100');
    url.searchParams.set('maxAudioChannels', '2');
    return this.authedGet(url, 'transcode', signal);
  }

  /** The original file for in-app preview, honouring a Range header (seeking). */
  async fetchPreview(trackId: string, range?: string, signal?: AbortSignal): Promise<Response> {
    const url = new URL(`${this.api.basePath}/Audio/${encodeURIComponent(trackId)}/stream`);
    url.searchParams.set('static', 'true');
    return this.authedGet(url, 'preview', signal, range ? { Range: range } : {});
  }

  private async authedGet(
    url: URL,
    what: string,
    signal?: AbortSignal,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    try {
      const res = await this.fetchImpl(url, {
        headers: { ...headers, Authorization: this.api.authorizationHeader },
        signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        const code =
          res.status === 404
            ? 'not-found'
            : res.status === 401
              ? 'unauthorized'
              : res.status === 403
                ? 'forbidden'
                : res.status >= 500
                  ? 'server-error'
                  : 'bad-response';
        throw new NetError(code, `${what} ${res.status}`, res.status);
      }
      return res;
    } catch (err) {
      throw toNetError(err);
    }
  }
}
