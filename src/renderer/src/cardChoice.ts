import type { CardView, ProfileView } from '@shared/ipc';

/** Which of the drives that are in gets the screen. */

export type CardKind =
  /** Can be used now. */
  | 'ready'
  /** Only needs opening. */
  | 'closed'
  /** Has something wrong that its own screen explains. */
  | 'fixable'
  /** Never a music card: left out of the way. */
  | 'ignore';

export function kindOf({ problems }: CardView): CardKind {
  if (!problems.length) return 'ready';
  if (problems.includes('too-big') || problems.includes('holds-music')) return 'ignore';
  return problems.every((p) => p === 'not-mounted') ? 'closed' : 'fixable';
}

export interface Choice {
  show: 'insert' | 'card' | 'picker';
  card?: CardView;
  ignored: CardView[];
}

export function choose(cards: CardView[], pickedId: string | null): Choice {
  const ignored = cards.filter((c) => kindOf(c) === 'ignore');
  const picked = cards.find((c) => c.volumeId === pickedId);
  if (picked) return { show: 'card', card: picked, ignored };
  const ready = cards.filter((c) => kindOf(c) === 'ready');
  // A card that can be used comes before any that can't yet.
  const from = ready.length ? ready : cards.filter((c) => kindOf(c) !== 'ignore');
  if (from.length === 1) return { show: 'card', card: from[0], ignored };
  return { show: from.length ? 'picker' : 'insert', ignored };
}

/** What can be taken out: anything open that could be a card, not the family's big drives. */
export function canTakeOut(cards: CardView[]): CardView[] {
  return cards.filter(
    (c) =>
      kindOf(c) !== 'ignore' &&
      !c.problems.includes('not-mounted') &&
      !c.problems.includes('music-unknown'),
  );
}

/** Cards that weren't in before. One that only got opened, or was ejected and left in, was. */
export function newlyInserted(before: string[], cards: CardView[]): CardView[] {
  return cards.filter((c) => !before.includes(c.volumeId) && kindOf(c) !== 'ignore');
}

export function ignoredNote({ label, problems }: CardView): string {
  const why = problems.includes('holds-music')
    ? 'your music library is on it'
    : 'this drive is too big';
  return `${label || 'A drive'} can't be a music card: ${why}.`;
}

/** The first choice no kid has taken yet; the first of all once they all are. */
export function firstUnused(choices: string[], used: string[]): string {
  return choices.find((c) => !used.includes(c)) ?? choices[0]!;
}

/** Who a card belongs to, as this computer knows them when it does. */
export function ownerOf(card: CardView, kids: ProfileView[]): CardView['owner'] {
  const local = kids.find((k) => k.id === card.localProfileId);
  if (!local || !card.owner) return card.owner;
  return { ...card.owner, name: local.name, avatar: local.avatar, color: local.color };
}
