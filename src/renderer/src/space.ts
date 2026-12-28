import type { CardContentsView } from '@shared/ipc';

/** The space meter, in percent of the card. What the app keeps back counts as used. */
export function meter(c: Pick<CardContentsView, 'sizeBytes' | 'roomBytes' | 'pendingAddBytes'>) {
  if (!c.sizeBytes) return { full: 0, staying: 0, coming: 0 };
  const share = (n: number) => Math.max(0, Math.min(100, (n / c.sizeBytes) * 100));
  const full = 100 - share(c.roomBytes);
  const coming = Math.min(full, share(c.pendingAddBytes));
  return { full, staying: full - coming, coming };
}
