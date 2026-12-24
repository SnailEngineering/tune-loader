import type { Track } from '@shared/library';
import { fold } from '../library/fold';
import type { PlayerPreset } from './presets';
import {
  dedupe,
  fitFolder,
  fitName,
  MAX_RELATIVE_PATH,
  sanitizeComponent,
  sanitizeFilename,
  type SanitizeOptions,
} from './sanitize';

/**
 * Card paths for tracks (PLAN §5.1). Paths already recorded in the manifest are reused as-is,
 * so they never move between syncs. New paths:
 *   artist-album: <root>/<AlbumArtist>/<Album> (<Year>)/[d-]NN - <Title>.<ext>
 *   books:        Audiobooks/<Author>/<Title>/NN - <Chapter>.<ext>
 *   flat:         <root>/<AlbumArtist> - <Album>/[d-]NN - <Title>.<ext>
 * An album has one folder, shortened to leave room for its longest name (file names give way only
 * when a longer one joins later). A folder belongs to one album: if another album (or foreign
 * files) already use that name, the new album gets `<Album> (2)`. Filenames dedupe
 * case-insensitively (FAT).
 */

/** Where the Y2 looks for audiobooks (it ignores case); other players just see a folder. */
export const BOOKS_ROOT = 'Audiobooks';

/** The Y2 joins folders with these names to the one above, which would merge two books. */
const DISC_LIKE = /^(disc|disk|cd|part|pt|vol|volume|tape|side)[\s._-]*\d+$/i;

export const VARIOUS_ARTISTS = 'Various Artists';

export interface PathState {
  musicRoot: string;
  booksRoot: string;
  /** Lower-cased card-relative paths of every file on the card (ours and foreign). */
  occupied: Set<string>;
  /** Lower-cased album folder → owning album ID (`foreign` for folders with files we don't own). */
  folderOwner: Map<string, string>;
  /** Album ID → its folder, original case. */
  albumFolder: Map<string, string>;
  /** Paths the manifest already assigns, by item ID. */
  existing: Map<string, string>;
}

const lower = (s: string) => s.toLowerCase();
const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/'));

/** Build PathState from the manifest's files and a card scan (all relative paths on the card). */
export function pathState(
  musicRoot: string,
  manifestFiles: { path: string; itemId: string; albumId?: string }[],
  cardFiles: string[],
  booksRoot = BOOKS_ROOT,
): PathState {
  const roots = [musicRoot, booksRoot].map((r) => `${lower(r)}/`);
  const occupied = new Set(cardFiles.map(lower));
  const folderOwner = new Map<string, string>();
  const albumFolder = new Map<string, string>();
  const existing = new Map<string, string>();
  const ours = new Set<string>();
  for (const f of manifestFiles) {
    occupied.add(lower(f.path));
    ours.add(lower(f.path));
    existing.set(f.itemId, f.path);
    if (f.albumId) {
      folderOwner.set(lower(parentOf(f.path)), f.albumId);
      albumFolder.set(f.albumId, parentOf(f.path));
    }
  }
  for (const p of cardFiles) {
    const dir = lower(parentOf(p));
    if (!ours.has(lower(p)) && !folderOwner.has(dir) && roots.some((r) => dir.startsWith(r))) {
      folderOwner.set(dir, 'foreign');
    }
  }
  return { musicRoot, booksRoot, occupied, folderOwner, albumFolder, existing };
}

/** What to group a song by. One without an album goes with the artist's others like it. */
export const albumKey = (t: Track) => t.albumId || `loose:${fold(t.albumArtist)}`;

function albumArtistOf(tracks: Track[]): string {
  const name = tracks[0]?.albumArtist?.trim();
  if (name) return name;
  const artists = new Set(tracks.flatMap((t) => t.artists));
  return artists.size === 1 ? [...artists][0]! : VARIOUS_ARTISTS;
}

function trackPrefix(t: Track, multiDisc: boolean, digits: number): string {
  if (t.trackNumber === undefined) return '';
  const n = String(t.trackNumber).padStart(digits, '0');
  return multiDisc ? `${t.discNumber ?? 1}-${n} - ` : `${n} - `;
}

/**
 * Assign paths for one album's tracks (all with the same `albumKey`), in order. Mutates `state`
 * so later albums see these paths as taken. `ext` gives the output extension per track ID.
 */
export function planAlbumPaths(
  tracks: Track[],
  ext: (t: Track) => string,
  p: PlayerPreset,
  asciiOnly: boolean,
  state: PathState,
): Map<string, string> {
  const out = new Map<string, string>();
  if (!tracks.length) return out;
  const key = albumKey(tracks[0]!);
  const opts: SanitizeOptions = {
    asciiOnly: asciiOnly || p.asciiOnly,
    maxComponent: p.maxComponent,
  };

  const fresh = tracks.filter((t) => {
    const known = state.existing.get(t.id);
    if (known) out.set(t.id, known);
    return !known;
  });
  if (!fresh.length) return out;

  // A long book needs 001, or simple players put 100 before 11.
  const digits = Math.max(2, String(Math.max(...tracks.map((t) => t.trackNumber ?? 0))).length);
  const multiDisc = new Set(tracks.map((t) => t.discNumber ?? 1)).size > 1;
  const named = fresh.map((t) => ({
    id: t.id,
    name: sanitizeFilename(
      `${trackPrefix(t, multiDisc, digits)}${t.name || 'Unknown'}`,
      ext(t),
      opts,
    ),
  }));

  // Folder: reuse this album's folder if it already has one, else claim a free name.
  let dir = state.albumFolder.get(key);
  if (!dir) {
    const artist = sanitizeComponent(albumArtistOf(tracks), opts);
    const book = !!tracks[0]!.book;
    const root = book ? state.booksRoot : state.musicRoot;
    // Songs without an album come from different years: theirs isn't part of the name.
    const year = book || !tracks[0]!.albumId ? undefined : tracks.find((t) => t.year)?.year;
    let albumName = tracks[0]!.album || 'Unknown Album';
    if (book && DISC_LIKE.test(albumName.trim()))
      albumName = `${albumArtistOf(tracks)} - ${albumName}`;
    const base =
      p.layout === 'flat'
        ? [sanitizeComponent(`${albumArtistOf(tracks)} - ${albumName}`, opts)]
        : [artist, sanitizeComponent(year ? `${albumName} (${year})` : albumName, opts)];
    const room = MAX_RELATIVE_PATH - 1 - Math.max(...named.map((f) => f.name.length));
    // Check who has the folder as it will be written: shortening can make two names alike.
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? '' : ` (${n})`;
      const parts = fitFolder([root, ...base], room - suffix.length);
      parts[parts.length - 1] += suffix;
      dir = parts.join('/');
      const owner = state.folderOwner.get(lower(dir));
      if (!owner || owner === key) break;
    }
    state.folderOwner.set(lower(dir), key);
    state.albumFolder.set(key, dir);
  }
  const folder = lower(dir);

  // Names already used in that folder (case-insensitive).
  const taken = new Set<string>();
  const prefix = `${folder}/`;
  for (const o of state.occupied)
    if (o.startsWith(prefix) && !o.slice(prefix.length).includes('/'))
      taken.add(o.slice(prefix.length));

  const room = MAX_RELATIVE_PATH - dir.length - 1;
  for (const { id, name } of named) {
    const path = `${dir}/${dedupe(fitName(name, room), taken, room)}`;
    out.set(id, path);
    state.occupied.add(lower(path));
    state.existing.set(id, path);
  }
  return out;
}
