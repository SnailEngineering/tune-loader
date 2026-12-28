import type { CardContentsView, CardSelectionView } from '@shared/ipc';
import { about, count, size } from './words';

/** What the card says about each pick, in the kid's words. */

/** The load button's words, or null when there is nothing to load. */
export function loadLabel(c: CardContentsView): string | null {
  const unfinished = c.selections.filter((s) => s.pending === 'finish').length;
  if (!c.pendingChanges) return c.interrupted ? '🚀 Finish loading' : null;
  return unfinished === c.pendingChanges
    ? '🚀 Finish loading'
    : `🚀 Load my card (${c.pendingChanges})`;
}

/** What to say on the page of a pick that is only partly there. */
export function finishHint(c: CardContentsView, book = false): string {
  const button = loadLabel(c) === '🚀 Finish loading' ? 'Finish loading' : 'Load my card';
  return `Some ${book ? 'chapters' : 'songs'} aren't on your card yet. Press ${button}.`;
}

/** The line under a pick's name on "My card". */
export function pickLine(s: CardSelectionView): string {
  const unit = s.key.startsWith('audiobookshelf:') ? 'part' : 'song';
  // All the songs can be there with the load still to end: a count of them would look wrong.
  const here =
    s.songs !== undefined && s.filesOnCard < s.songs
      ? `${s.filesOnCard} of ${count(s.songs, unit)}`
      : count(s.songs ?? s.filesOnCard, unit);
  // The kid may never have used it: a card can change hands.
  if (s.unused && s.pending !== 'remove')
    return `${s.filesOnCard ? here : 'Never loaded'} · from other music`;
  switch (s.pending) {
    case 'add':
      return 'Waiting to load';
    case 'remove':
      return 'Coming off';
    case 'update':
      return 'Changed · Load to update';
    case 'finish':
      return s.failedSongs
        ? `${here} · ${s.failedSongs} couldn't be copied`
        : `${here} · Not finished`;
    default:
      return s.type === 'Audio' ? 'Song' : count(s.filesOnCard, unit);
  }
}

/** How much room it takes, or nothing to say. */
export function pickSize({ size: s }: CardSelectionView): string | null {
  if (!s?.bytes) return null;
  if (s.bytes < 1e6 || s.is === 'exact') return size(s.bytes);
  return s.is === 'about' ? about(s.bytes) : `up to ${size(s.bytes)}`;
}

/** Why it takes less room than its songs do. */
export function sharedLine({ size: s, type }: CardSelectionView): string | null {
  if (!s || s.shared === 'none') return null;
  if (s.shared === 'some') return 'some in other picks too';
  return type === 'Audio' ? 'in another pick too' : 'all in other picks too';
}

/** The picks' keys, biggest first; the ones of unknown size last. */
export const biggestFirst = (picks: CardSelectionView[]): string[] =>
  picks.toSorted((a, b) => (b.size?.bytes ?? -1) - (a.size?.bytes ?? -1)).map((s) => s.key);

/** Under "Load your card first?". */
export const takeOutQuestion = (waiting: CardContentsView['worthLoading']) =>
  waiting === 'removals'
    ? 'Some music is still waiting to come off your card.'
    : waiting === 'both'
      ? "Your card isn't up to date yet."
      : "You picked things that aren't on your card yet.";

/** A pick that was refused, by name: the kid may have moved on by the time the answer comes. */
export function wontFit(name: string): string {
  const short = name.length > 40 ? `${name.slice(0, 39).trimEnd()}…` : name;
  return `“${short}” won't fit on your card! Take something off first.`;
}
