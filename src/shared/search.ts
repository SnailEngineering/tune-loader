import { fold } from './fold';
import type { AlbumSummary, ArtistSummary, PlaylistSummary } from './library';

/**
 * Search over the saved library, so it works with the server off and answers at once. Every word
 * typed has to begin a word of the name or artist, or be somewhere in the name; when that finds
 * little, small typos are let through.
 */

const MAX_PER_KIND = 50;
/** Below this many finds, typos are worth guessing at. */
const FEW = 5;

interface Entry<T> {
  item: T;
  name: string;
  /** Of the name, and the artist. */
  words: string[];
}

export interface SearchIndex {
  albums: Entry<AlbumSummary>[];
  artists: Entry<ArtistSummary>[];
  playlists: Entry<PlaylistSummary>[];
}

export interface Found {
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
}

type Searchable = {
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
};

const wordsOf = (folded: string) => folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function entry<T extends { name: string }>(item: T, artist = ''): Entry<T> {
  const name = fold(item.name);
  return { item, name, words: wordsOf(artist ? `${name} ${fold(artist)}` : name) };
}

/** Folds every name once, ready for searching. */
export function searchIndex(library: Searchable): SearchIndex {
  return {
    albums: library.albums.map((a) => entry(a, a.albumArtist)),
    artists: library.artists.map((a) => entry(a)),
    playlists: library.playlists.map((p) => entry(p)),
  };
}

/** How many typos a word of this length may have. */
const typos = (word: string) => (word.length < 4 ? 0 : word.length < 8 ? 1 : 2);

/**
 * Whether `word` begins with `typed`, give or take `max` letters wrong, missing, added or
 * swapped with their neighbour.
 */
function nearly(typed: string, word: string, max: number): boolean {
  if (word.length < typed.length - max) return false;
  const width = Math.min(word.length, typed.length + max);
  let before: number[] = [];
  let row = Array.from({ length: width + 1 }, (_, j) => j);
  for (let i = 1; i <= typed.length; i++) {
    const next = [i];
    let best = i;
    for (let j = 1; j <= width; j++) {
      const same = typed[i - 1] === word[j - 1];
      let d = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && typed[i - 1] === word[j - 2] && typed[i - 2] === word[j - 1])
        d = Math.min(d, before[j - 2]! + 1);
      next.push(d);
      best = Math.min(best, d);
    }
    if (best > max) return false;
    before = row;
    row = next;
  }
  // The least over every beginning of the word.
  return Math.min(...row) <= max;
}

export function searchLibrary(index: SearchIndex, term: string): Found {
  const text = fold(term);
  const typed = wordsOf(text);
  if (!typed.length) return { albums: [], artists: [], playlists: [] };

  const starts = (e: Entry<unknown>, w: string) => e.words.some((x) => x.startsWith(w));
  /** 0 the name starts with the text, 1 every word starts one, 2 a word is inside the name. */
  const rank = (e: Entry<unknown>) => {
    if (e.name.startsWith(text)) return 0;
    let worst = 1;
    for (const w of typed)
      if (!starts(e, w)) {
        if (!e.name.includes(w)) return null;
        worst = 2;
      }
    return worst;
  };
  const rankAll = <T>(entries: Entry<T>[]) => entries.map((e) => ({ e, rank: rank(e) }));
  const kinds = {
    albums: rankAll(index.albums),
    artists: rankAll(index.artists),
    playlists: rankAll(index.playlists),
  };

  const found = Object.values(kinds)
    .flat()
    .filter((r) => r.rank !== null).length;
  if (found < FEW) {
    // The same words turn up again and again across a library.
    const seen = typed.map(() => new Map<string, boolean>());
    const like = (i: number, word: string) => {
      let is = seen[i]!.get(word);
      if (is === undefined) {
        const w = typed[i]!;
        seen[i]!.set(word, (is = typos(w) > 0 && nearly(w, word, typos(w))));
      }
      return is;
    };
    const close = (e: Entry<unknown>) =>
      typed.every(
        (w, i) => e.name.includes(w) || e.words.some((x) => x.startsWith(w) || like(i, x)),
      );
    for (const results of Object.values(kinds))
      for (const r of results) if (r.rank === null && close(r.e)) r.rank = 3;
  }

  const best = <T>(results: { e: Entry<T>; rank: number | null }[]) =>
    results
      .filter((r) => r.rank !== null)
      .sort((a, b) => a.rank! - b.rank!)
      .slice(0, MAX_PER_KIND)
      .map((r) => r.e.item);
  return {
    albums: best<AlbumSummary>(kinds.albums),
    artists: best<ArtistSummary>(kinds.artists),
    playlists: best<PlaylistSummary>(kinds.playlists),
  };
}
