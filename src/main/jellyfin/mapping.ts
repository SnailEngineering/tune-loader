import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import type { AlbumSummary, ArtistSummary, PlaylistSummary, Track } from '@shared/library';
import type { MusicBrainzIds } from '@shared/schemas/common';

/** Jellyfin BaseItemDto → source-neutral library types (PLAN Q9). Pure functions, unit-tested. */

const TICKS_PER_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ticksToMs = (ticks: number | null | undefined): number | undefined =>
  typeof ticks === 'number' ? Math.round(ticks / TICKS_PER_MS) : undefined;

export function musicBrainzFrom(
  providerIds: Record<string, string | null> | null | undefined,
): MusicBrainzIds | undefined {
  if (!providerIds) return undefined;
  const pick = (key: string) => {
    const v = providerIds[key];
    return v && UUID.test(v) ? v.toLowerCase() : undefined;
  };
  const ids: MusicBrainzIds = {
    album: pick('MusicBrainzAlbum'),
    releaseGroup: pick('MusicBrainzReleaseGroup'),
    albumArtist: pick('MusicBrainzAlbumArtist'),
    track: pick('MusicBrainzTrack'),
  };
  const clean = Object.fromEntries(Object.entries(ids).filter(([, v]) => v)) as MusicBrainzIds;
  return Object.keys(clean).length ? clean : undefined;
}

function req<T>(v: T | null | undefined, what: string): T {
  if (v === null || v === undefined) throw new Error(`Jellyfin item missing ${what}`);
  return v;
}

export function toArtist(serverId: string, dto: BaseItemDto): ArtistSummary {
  const name = req(dto.Name, 'Name');
  return {
    source: 'jellyfin',
    serverId,
    id: req(dto.Id, 'Id'),
    name,
    sortName: dto.SortName ?? name,
    imageTag: dto.ImageTags?.['Primary'] ?? undefined,
    musicBrainz: musicBrainzFrom(dto.ProviderIds),
  };
}

export function toAlbum(serverId: string, dto: BaseItemDto): AlbumSummary {
  const name = req(dto.Name, 'Name');
  return {
    source: 'jellyfin',
    serverId,
    id: req(dto.Id, 'Id'),
    name,
    sortName: dto.SortName ?? name,
    albumArtist: dto.AlbumArtist ?? dto.AlbumArtists?.[0]?.Name ?? 'Unknown Artist',
    albumArtistIds: (dto.AlbumArtists ?? []).map((a) => a.Id).filter((id): id is string => !!id),
    year: dto.ProductionYear ?? undefined,
    trackCount: dto.ChildCount ?? undefined,
    durationMs: ticksToMs(dto.RunTimeTicks ?? dto.CumulativeRunTimeTicks),
    imageTag: dto.ImageTags?.['Primary'] ?? undefined,
    addedAt: dto.DateCreated ?? undefined,
    musicBrainz: musicBrainzFrom(dto.ProviderIds),
  };
}

export function toTrack(serverId: string, dto: BaseItemDto): Track {
  const source = dto.MediaSources?.[0];
  const audio = source?.MediaStreams?.find((s) => s.Type === 'Audio');
  const name = req(dto.Name, 'Name');
  return {
    source: 'jellyfin',
    serverId,
    id: req(dto.Id, 'Id'),
    albumId: dto.AlbumId ?? '',
    album: dto.Album ?? '',
    name,
    artists: dto.Artists?.length ? dto.Artists : dto.AlbumArtist ? [dto.AlbumArtist] : [],
    albumArtist: dto.AlbumArtist ?? dto.Artists?.[0] ?? 'Unknown Artist',
    trackNumber: dto.IndexNumber ?? undefined,
    discNumber: dto.ParentIndexNumber ?? undefined,
    year: dto.ProductionYear ?? undefined,
    genres: dto.Genres ?? [],
    durationMs: ticksToMs(dto.RunTimeTicks) ?? 0,
    file: {
      container: (source?.Container ?? dto.Container ?? 'unknown').toLowerCase(),
      codec: audio?.Codec?.toLowerCase() ?? undefined,
      bitrate: audio?.BitRate ?? source?.Bitrate ?? undefined,
      sampleRate: audio?.SampleRate ?? undefined,
      channels: audio?.Channels ?? undefined,
      sizeBytes: source?.Size ?? undefined,
    },
    imageTag: dto.ImageTags?.['Primary'] ?? dto.AlbumPrimaryImageTag ?? undefined,
    musicBrainz: musicBrainzFrom(dto.ProviderIds),
  };
}

export function toPlaylist(serverId: string, dto: BaseItemDto): PlaylistSummary {
  return {
    source: 'jellyfin',
    serverId,
    id: req(dto.Id, 'Id'),
    name: req(dto.Name, 'Name'),
    trackCount: dto.ChildCount ?? undefined,
    durationMs: ticksToMs(dto.RunTimeTicks ?? dto.CumulativeRunTimeTicks),
    imageTag: dto.ImageTags?.['Primary'] ?? undefined,
  };
}
