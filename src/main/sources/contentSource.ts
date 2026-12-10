import type { SourceKind } from '@shared/schemas/common';
import type {
  AlbumSummary,
  ArtistSummary,
  PlaylistEntry,
  PlaylistSummary,
  SearchResults,
  Track,
} from '@shared/library';

/**
 * A place music (or later, audiobooks) comes from, seen through one kid's account
 * (PLAN Q9, Phase 1 "ContentSource interface"). Library cache, planner and downloader depend
 * only on this, never on Jellyfin types.
 */
export interface ContentSource {
  readonly kind: SourceKind;
  readonly serverId: string;

  listArtists(): Promise<ArtistSummary[]>;
  listAlbums(): Promise<AlbumSummary[]>;
  albumTracks(albumId: string): Promise<Track[]>;
  listPlaylists(): Promise<PlaylistSummary[]>;
  playlistEntries(playlistId: string): Promise<PlaylistEntry[]>;
  search(term: string): Promise<SearchResults>;
  /** Fetch cover art bytes at roughly `size` px (never upscaled by the server on 12.x). */
  fetchCover(
    itemId: string,
    imageTag: string | undefined,
    size: number,
    opts?: { jpeg?: boolean; quality?: number; signal?: AbortSignal },
  ): Promise<Response>;
  /** The track's audio: the original file, or a server transcode to MP3 (PLAN §5.3). */
  fetchAudio(trackId: string, req: AudioRequest, signal?: AbortSignal): Promise<Response>;
}

export interface AudioRequest {
  transcode: boolean;
  /** Target bitrate for transcodes, bits/s. */
  bitrate?: number;
}
