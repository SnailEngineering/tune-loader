import { useEffect, useRef, useState } from 'react';
import type { Result } from '@shared/ipc';
import { api, kidMessage } from './api';

/** What `api` says about one thing, which may be a saved copy from last time. */
export interface Asked<T> {
  view: T | null;
  /** In words for a kid. Only while there is nothing to show. */
  error: string | null;
  /** Ask once more. */
  again: () => Promise<void>;
  /** Something changed here: this is how it is now, whatever is still being answered. */
  set: (view: T) => void;
}

/**
 * What an open page shows. It is asked for again, quietly, whenever `refreshed` goes up; an answer
 * that is worse than what is there already changes nothing.
 */
export function useAsked<T extends { fromCache: boolean }>(
  ask: (from: typeof api) => Promise<Result<T>>,
  refreshed: number,
): Asked<T> {
  const [view, setView] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);
  const again = () => {
    const mine = ++turn.current;
    return ask(api).then((r) => {
      if (mine !== turn.current) return;
      setError(r.ok ? null : kidMessage(r.error));
      if (r.ok) setView((now) => (now && !now.fromCache && r.value.fromCache ? now : r.value));
    });
  };
  useEffect(() => {
    void again();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ask` is a new function each time
  }, [refreshed]);
  return {
    view,
    error: view ? null : error,
    again,
    set: (next) => {
      turn.current++;
      setView(next);
    },
  };
}
