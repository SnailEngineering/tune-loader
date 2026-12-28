import type { LoadKind } from '@shared/ipc';

/** Numbers in words a kid can read. */

/** "1 song", "2 songs". */
export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** "2 songs", "2 chapters" or "2 songs and chapters", whichever a load was of. */
export function tracks(n: number, what: LoadKind | undefined, adjective = ''): string {
  if (what === 'both')
    return `${n} ${adjective}${n === 1 ? 'song or chapter' : 'songs and chapters'}`;
  return count(n, adjective + (what === 'books' ? 'chapter' : 'song'));
}

/** A number of bytes, in the units card makers print (1 GB = 1000 MB). */
export function size(bytes: number): string {
  const mb = Math.round(bytes / 1e6);
  if (bytes < 1e6) return 'less than 1 MB';
  if (mb < 1000) return `${mb} MB`;
  return `${(bytes / 1e9).toFixed(bytes < 9.95e9 ? 1 : 0)} GB`;
}

/** An estimate: "about 340 MB". */
export function about(bytes: number): string {
  return bytes < 1e6 ? size(bytes) : `about ${size(bytes)}`;
}

/** How full a card is, from the share of it used, in percent. */
export function fullness(percent: number): string {
  if (percent < 75) return 'Lots of room';
  return percent < 99 ? 'Almost full' : 'Full';
}

/** The room left for more music: "1.2 GB left". */
export function room(bytes: number): string {
  return bytes < 1e6 ? 'No room left' : `${size(bytes)} left`;
}
