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
  fetchCover(itemId: string, imageTag: string | undefined, size: number): Promise<Response>;
}
