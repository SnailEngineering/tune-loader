import type { MusicBrainzIds, SourceKind } from './schemas/common';

/**
 * Source-neutral library types (PLAN Q9): the renderer, planner and cache only see these,
 * never Jellyfin or Plex types.
 */

export interface ItemRef {
  source: SourceKind;
  serverId: string;
  id: string;
}

export interface ArtistSummary extends ItemRef {
  name: string;
  sortName: string;
  imageTag?: string;
  musicBrainz?: MusicBrainzIds;
}

export interface AlbumSummary extends ItemRef {
  name: string;
  sortName: string;
  albumArtist: string;
  albumArtistIds: string[];
  year?: number;
  trackCount?: number;
  durationMs?: number;
  imageTag?: string;
  /** ISO date the server added it, for the "New!" tab. */
  addedAt?: string;
  musicBrainz?: MusicBrainzIds;
}

export interface Track extends ItemRef {
  albumId: string;
  album: string;
  name: string;
  artists: string[];
  albumArtist: string;
  trackNumber?: number;
  discNumber?: number;
  year?: number;
  genres: string[];
  durationMs: number;
  /** Source file facts (PLAN §5.3 transcode decision). */
  file: {
    container: string;
    codec?: string;
    bitrate?: number;
    sampleRate?: number;
    channels?: number;
    sizeBytes?: number;
  };
  imageTag?: string;
  musicBrainz?: MusicBrainzIds;
}

export interface PlaylistSummary extends ItemRef {
  name: string;
  trackCount?: number;
  durationMs?: number;
  imageTag?: string;
  /** The kid can't change it (an .m3u in a music folder, a Plex smart playlist). */
  readOnly?: boolean;
}

export interface PlaylistEntry {
  /** Playlist entry ID: remove/move use this, so the same song can appear twice (PLAN §3.2). */
  entryId: string;
  track: Track;
}

export interface SearchResults {
  artists: ArtistSummary[];
  albums: AlbumSummary[];
  tracks: Track[];
}
