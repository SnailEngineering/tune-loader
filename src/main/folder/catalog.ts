import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { AlbumSummary, ArtistSummary, Track } from '@shared/library';
import { hasOnlineCover } from '../library/coverFinder';
import { inFolders, type FolderIndex, type IndexedFile } from './index';
import { fromPath } from './tags';

/** The folder index arranged as artists, albums and tracks for one kid. Pure. */

export type CoverRef =
  | { kind: 'file'; rel: string }
  | { kind: 'embedded'; rel: string }
  | { kind: 'online'; album: AlbumSummary };

export interface Catalog {
  artists: ArtistSummary[];
  albums: AlbumSummary[];
  /** Album ID → tracks in play order. */
  albumTracks: Map<string, Track[]>;
  tracks: Map<string, { track: Track; rel: string }>;
  /** NFC path → track, for `.m3u` files. */
  byPath: Map<string, Track>;
  covers: Map<string, CoverRef>;
}

const hash = (...parts: string[]) =>
  createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 32);
const tagFor = (...parts: (string | number)[]) => hash(...parts.map(String)).slice(0, 16);
const sortName = (s: string) => s.replace(/^(the|an?)\s+/i, '').toLowerCase();
const byName = <T extends { sortName: string }>(a: T, b: T) => a.sortName.localeCompare(b.sortName);

export function buildCatalog(
  sourceId: string,
  data: FolderIndex['contents'],
  folders: string[],
): Catalog {
  const from = { source: 'folder' as const, serverId: sourceId };
  type Song = { rel: string; file: IndexedFile; path: ReturnType<typeof fromPath> };
  const groups = new Map<string, Song[]>();
  for (const [rel, file] of Object.entries(data.files)) {
    if (!inFolders(rel, folders)) continue;
    const path = fromPath(rel);
    const { album = path.album ?? '', albumArtist = '' } = file.tags;
    const key = [path.albumDir, album, albumArtist].join('\0').normalize('NFC').toLowerCase();
    const list = groups.get(key);
    if (list) list.push({ rel, file, path });
    else groups.set(key, [{ rel, file, path }]);
  }

  const out: Catalog = {
    artists: [],
    albums: [],
    albumTracks: new Map(),
    tracks: new Map(),
    byPath: new Map(),
    covers: new Map(),
  };
  const artists = new Map<string, { summary: ArtistSummary; dirs: Set<string> }>();

  for (const [key, songs] of groups) {
    const { tags, picture } = songs[0]!.file;
    const { path } = songs[0]!;
    const named = new Set(songs.map((s) => s.file.tags.artists[0]).filter(Boolean));
    const albumArtist =
      tags.albumArtist ??
      (songs.some((s) => s.file.tags.compilation) || named.size > 1
        ? 'Various Artists'
        : ([...named][0] ?? path.artist ?? 'Unknown Artist'));
    const albumId = hash(sourceId, 'album', key);
    const artistId = hash(sourceId, 'artist', albumArtist.normalize('NFC').toLowerCase());
    const name = tags.album ?? path.album ?? 'Unknown Album';
    const year = tags.year ?? path.year;

    const tracks = songs
      .map(({ rel, file: f, path: p }) => {
        const track: Track = {
          ...from,
          id: hash(sourceId, 'track', rel.normalize('NFC')),
          albumId,
          album: name,
          name: f.tags.title ?? p.title,
          artists: f.tags.artists.length ? f.tags.artists : [albumArtist],
          albumArtist,
          trackNumber: f.tags.trackNumber ?? p.trackNumber,
          discNumber: f.tags.discNumber ?? p.discNumber,
          year: f.tags.year ?? year,
          genres: f.tags.genres,
          durationMs: f.tags.durationMs,
          file: { ...f.tags.file, sizeBytes: f.size },
          musicBrainz: f.tags.musicBrainz,
        };
        return { rel, track };
      })
      .sort(
        (a, b) =>
          (a.track.discNumber ?? 1) - (b.track.discNumber ?? 1) ||
          (a.track.trackNumber ?? 9999) - (b.track.trackNumber ?? 9999) ||
          a.rel.localeCompare(b.rel),
      );
    for (const t of tracks) {
      out.tracks.set(t.track.id, t);
      out.byPath.set(t.rel.normalize('NFC'), t.track);
    }
    out.albumTracks.set(
      albumId,
      tracks.map((t) => t.track),
    );

    const album: AlbumSummary = {
      ...from,
      id: albumId,
      name,
      sortName: sortName(name),
      albumArtist,
      albumArtistIds: [artistId],
      year,
      trackCount: tracks.length,
      durationMs: tracks.reduce((n, t) => n + t.track.durationMs, 0),
      addedAt: new Date(Math.max(...songs.map((s) => s.file.mtimeMs))).toISOString(),
      musicBrainz: tags.musicBrainz,
    };
    const dir = [path.albumDir, posix.dirname(songs[0]!.rel)].find((d) => data.covers[d]);
    const withPicture = songs.find((s) => s.file.picture);
    if (dir !== undefined) {
      const c = data.covers[dir]!;
      const rel = dir ? `${dir}/${c.name}` : c.name;
      out.covers.set(albumId, { kind: 'file', rel });
      album.imageTag = tagFor(rel, c.mtimeMs);
    } else if (withPicture ?? picture) {
      const s = withPicture ?? songs[0]!;
      out.covers.set(albumId, { kind: 'embedded', rel: s.rel });
      album.imageTag = tagFor(s.rel, s.file.mtimeMs);
    } else if (hasOnlineCover(album.musicBrainz)) {
      out.covers.set(albumId, { kind: 'online', album });
      album.imageTag = tagFor('online', albumId);
    }
    out.albums.push(album);

    const artist = artists.get(artistId) ?? {
      summary: { ...from, id: artistId, name: albumArtist, sortName: sortName(albumArtist) },
      dirs: new Set<string>(),
    };
    artist.dirs.add(posix.dirname(path.albumDir));
    // An artist picture if there is one, else one of their albums.
    if (!artist.summary.imageTag && album.imageTag) {
      artist.summary.imageTag = album.imageTag;
      out.covers.set(artistId, out.covers.get(albumId)!);
    }
    artists.set(artistId, artist);
  }

  for (const { summary, dirs } of artists.values()) {
    const dir = [...dirs].find((d) => data.artistImages[d]);
    if (dir !== undefined) {
      const img = data.artistImages[dir]!;
      const rel = dir === '.' ? img.name : `${dir}/${img.name}`;
      summary.imageTag = tagFor(rel, img.mtimeMs);
      out.covers.set(summary.id, { kind: 'file', rel });
    }
    out.artists.push(summary);
  }
  out.albums.sort(byName);
  out.artists.sort(byName);
  return out;
}
