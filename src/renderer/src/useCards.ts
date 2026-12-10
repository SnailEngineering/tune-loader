import { useEffect, useState } from 'react';
import type { CardView } from '@shared/ipc';
import { api } from './api';

/** Live list of inserted cards: initial fetch plus push updates from main. */
export function useCards(): CardView[] | null {
  const [cards, setCards] = useState<CardView[] | null>(null);
  useEffect(() => {
    let live = true;
    const off = api.onCardsChanged((c) => live && setCards(c));
    void api.cards().then((c) => live && setCards((prev) => prev ?? c));
    return () => {
      live = false;
      off();
    };
  }, []);
  return cards;
}
