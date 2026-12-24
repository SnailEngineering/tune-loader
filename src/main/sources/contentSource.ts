import type { SourceKind } from '@shared/schemas/common';
import type {
  ItemRef,
  AlbumSummary,
  ArtistSummary,
  PlaylistEntry,
  PlaylistSummary,
  SearchResults,
  Track,
} from '@shared/library';

/**
 * A place music comes from, seen through one kid's account
 * (PLAN Q9, Phase 1 "ContentSource interface"). Library cache, planner and downloader depend
 * only on this, never on Jellyfin or Plex types.
 */
export interface ContentSource {
  readonly kind: SourceKind;
  readonly serverId: string;
  /** Highest MP3 bitrate its conversions really reach (Jellyfin caps this), bits/s. */
  readonly maxTranscodeBitrate?: number;
  /** False when `durationMs` may be a guess, so it can't be used to spot cut-off files. */
  readonly exactDurations?: boolean;

  listArtists(): Promise<ArtistSummary[]>;
  listAlbums(): Promise<AlbumSummary[]>;
  albumTracks(albumId: string): Promise<Track[]>;
  listPlaylists(): Promise<PlaylistSummary[]>;
  playlistEntries(playlistId: string): Promise<PlaylistEntry[]>;
  /**
   * Songs that are in a playlist but hidden from this kid, though still at the source. They stay
   * on a card that has them: hiding music never deletes it.
   */
  hiddenInPlaylist?(playlistId: string): Promise<string[]>;
  search(term: string): Promise<SearchResults>;
  /** Fetch cover art bytes at roughly `size` px (never upscaled by the server on 12.x). */
  fetchCover(
    itemId: string,
    imageTag: string | undefined,
    size: number,
    opts?: { jpeg?: boolean; quality?: number; signal?: AbortSignal },
  ): Promise<Response>;
  /** The track's audio: the original file, or converted to MP3 (PLAN §5.3). */
  fetchAudio(trackId: string, req: AudioRequest, signal?: AbortSignal): Promise<Response>;
  /** The original file for in-app preview, honouring a Range header (seeking). */
  fetchPreview(trackId: string, range?: string, signal?: AbortSignal): Promise<Response>;
  /** Done with this album for now: temporary downloads can go. */
  release?(albumId: string): Promise<void>;

  // Playlist editing. Fails with NetError('read-only') for playlists the kid can't change.
  createPlaylist(name: string, trackIds?: string[]): Promise<string>;
  renamePlaylist(playlistId: string, name: string): Promise<void>;
  deletePlaylist(playlistId: string): Promise<void>;
  /** Append tracks, skipping ones already there. Returns the ids actually added. */
  addToPlaylist(playlistId: string, trackIds: string[]): Promise<string[]>;
  removeFromPlaylist(playlistId: string, entryIds: string[]): Promise<void>;
  movePlaylistEntry(playlistId: string, entryId: string, newIndex: number): Promise<void>;
}

/** The source an item came from, out of the ones a kid has. */
export function sourceOf(
  sources: readonly (ContentSource | undefined)[],
  item: Pick<ItemRef, 'source' | 'serverId'>,
): ContentSource | undefined {
  return sources.find((s) => s?.kind === item.source && s.serverId === item.serverId);
}

export interface AudioRequest {
  transcode: boolean;
  /** Target bitrate for transcodes, bits/s. */
  bitrate?: number;
  /**
   * For a source that downloads before it answers: what has arrived since the last call. Calling
   * it at all says that the response's own bytes are not to be counted again.
   */
  onBytes?: (bytes: number) => void;
}
