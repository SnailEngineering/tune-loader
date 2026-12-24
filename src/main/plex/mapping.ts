import type { AlbumSummary, ArtistSummary, PlaylistSummary, Track } from '@shared/library';

/** Plex metadata → source-neutral library types. Pure functions, unit-tested. */

export interface PlexItem {
  ratingKey?: string;
  parentRatingKey?: string;
  grandparentRatingKey?: string;
  type?: string;
  title?: string;
  titleSort?: string;
  parentTitle?: string;
  grandparentTitle?: string;
  /** The track's own artist, when it differs from the album artist. */
  originalTitle?: string;
  index?: number;
  parentIndex?: number;
  year?: number;
  parentYear?: number;
  duration?: number;
  addedAt?: number;
  leafCount?: number;
  thumb?: string;
  composite?: string;
  smart?: boolean;
  playlistItemID?: number;
  Genre?: { tag?: string }[];
  Guid?: { id?: string }[];
  Media?: {
    bitrate?: number;
    audioCodec?: string;
    audioChannels?: number;
    container?: string;
    Part?: { key?: string; size?: number; container?: string }[];
  }[];
}

/**
 * Plex numbers items 1, 2, 3… on every server. Adding part of the server's ID keeps songs from
 * two servers apart on a card and in the cover cache.
 */
export class PlexIds {
  private readonly prefix: string;
  constructor(readonly serverId: string) {
    this.prefix = `${serverId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}-`;
  }
  wrap(ratingKey: string | undefined): string {
    if (!ratingKey) throw new Error('Plex item has no ratingKey');
    return `${this.prefix}${ratingKey}`;
  }
  /** The number to use in server paths, or null if this isn't one of this server's IDs. */
  unwrap(id: string): string | null {
    const key = id.startsWith(this.prefix) ? id.slice(this.prefix.length) : '';
    return /^\d+$/.test(key) ? key : null;
  }
}

/** `/library/metadata/2/thumb/1798085234` → `1798085234`: changes when the picture does. */
const stamp = (path: string | undefined) => /\/(\d+)$/.exec(path ?? '')?.[1];
const iso = (seconds: number | undefined) =>
  seconds ? new Date(seconds * 1000).toISOString() : undefined;

function mbid(i: PlexItem): string | undefined {
  const guid = i.Guid?.find((g) => g.id?.startsWith('mbid://'))?.id?.slice(7);
  return guid && /^[0-9a-f-]{36}$/i.test(guid) ? guid.toLowerCase() : undefined;
}

const ref = (ids: PlexIds, i: PlexItem) => ({
  source: 'plex' as const,
  serverId: ids.serverId,
  id: ids.wrap(i.ratingKey),
});

export function toArtist(ids: PlexIds, i: PlexItem): ArtistSummary {
  const name = i.title ?? 'Unknown Artist';
  return { ...ref(ids, i), name, sortName: i.titleSort ?? name, imageTag: stamp(i.thumb) };
}

export function toAlbum(ids: PlexIds, i: PlexItem): AlbumSummary {
  const name = i.title ?? 'Unknown Album';
  const album = mbid(i);
  return {
    ...ref(ids, i),
    name,
    sortName: i.titleSort ?? name,
    albumArtist: i.parentTitle ?? 'Unknown Artist',
    albumArtistIds: i.parentRatingKey ? [ids.wrap(i.parentRatingKey)] : [],
    year: i.year,
    trackCount: i.leafCount,
    imageTag: stamp(i.thumb),
    addedAt: iso(i.addedAt),
    musicBrainz: album ? { album } : undefined,
  };
}

export function toTrack(ids: PlexIds, i: PlexItem): Track {
  const media = i.Media?.[0];
  const part = media?.Part?.[0];
  const albumArtist = i.grandparentTitle ?? 'Unknown Artist';
  return {
    ...ref(ids, i),
    albumId: i.parentRatingKey ? ids.wrap(i.parentRatingKey) : '',
    album: i.parentTitle ?? '',
    name: i.title ?? 'Unknown',
    artists: [i.originalTitle || albumArtist],
    albumArtist,
    trackNumber: i.index,
    discNumber: i.parentIndex,
    year: i.parentYear ?? i.year,
    genres: (i.Genre ?? []).map((g) => g.tag).filter((g): g is string => !!g),
    durationMs: i.duration ?? 0,
    file: {
      container: (part?.container ?? media?.container ?? 'unknown').toLowerCase(),
      codec: media?.audioCodec?.toLowerCase(),
      bitrate: media?.bitrate ? media.bitrate * 1000 : undefined,
      channels: media?.audioChannels,
      sizeBytes: part?.size,
    },
  };
}

export function toPlaylist(ids: PlexIds, i: PlexItem): PlaylistSummary {
  const tag = stamp(i.composite);
  return {
    ...ref(ids, i),
    name: i.title ?? 'Playlist',
    trackCount: i.leafCount,
    durationMs: i.duration,
    // The "p" tells fetchCover to use the playlist picture address.
    imageTag: tag && i.leafCount ? `p${tag}` : undefined,
    readOnly: i.smart || undefined,
  };
}
