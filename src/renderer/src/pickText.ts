import type { CardContentsView, CardSelectionView } from '@shared/ipc';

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
export function finishHint(c: CardContentsView): string {
  const button = loadLabel(c) === '🚀 Finish loading' ? 'Finish loading' : 'Load my card';
  return `Some songs aren't on your card yet. Press ${button}.`;
}

/** The line under a pick's name on "My card". */
export function pickLine(s: CardSelectionView): string {
  const unit = s.key.startsWith('audiobookshelf:') ? 'parts' : 'songs';
  // All the songs can be there with the load still to end: a count of them would look wrong.
  const count =
    s.songs !== undefined && s.filesOnCard < s.songs
      ? `${s.filesOnCard} of ${s.songs} ${unit}`
      : `${s.songs ?? s.filesOnCard} ${unit}`;
  // The kid may never have used it: a card can change hands.
  if (s.unused && s.pending !== 'remove')
    return `${s.filesOnCard ? count : 'Never loaded'} · from other music`;
  switch (s.pending) {
    case 'add':
      return 'Waiting to load';
    case 'remove':
      return 'Coming off';
    case 'update':
      return 'Changed · Load to update';
    case 'finish':
      return s.failedSongs
        ? `${count} · ${s.failedSongs} couldn't be copied`
        : `${count} · Not finished`;
    default:
      return `${s.filesOnCard} ${unit}`;
  }
}
