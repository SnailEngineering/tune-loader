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

/** The line under a pick's name on "My card". */
export function pickLine(s: CardSelectionView): string {
  const unit = s.key.startsWith('audiobookshelf:') ? 'parts' : 'songs';
  switch (s.pending) {
    case 'add':
      return 'Waiting to load';
    case 'remove':
      return 'Coming off';
    case 'update':
      return 'Changed · Load to update';
    case 'finish': {
      const have = Math.min(s.filesOnCard, s.songs ?? s.filesOnCard);
      const count = `${have} of ${s.songs} ${unit}`;
      return s.failedSongs
        ? `${count} · ${s.failedSongs} couldn't be copied`
        : `${count} · Not finished`;
    }
    default:
      return `${s.filesOnCard} ${unit}`;
  }
}
