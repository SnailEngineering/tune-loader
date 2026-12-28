import { useEffect, useRef, useState } from 'react';
import type { LibraryView } from '@shared/ipc';
import { api, kidMessage } from './api';
import { LibraryKeeper, sameLibrary } from './freshness';

/** How often to see whether it is time to ask. */
const TICK_MS = 15_000;

/** The kid's library, kept up to date while it is on screen. `paused`: a card is being loaded. */
export function useLibrary(paused: boolean) {
  const [library, setLibrary] = useState<LibraryView | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Counts answers from the source itself: each is a chance that something has changed there. */
  const [refreshed, setRefreshed] = useState(0);
  const keeper = useRef<LibraryKeeper | null>(null);

  useEffect(() => {
    const k = new LibraryKeeper({
      saved: () => api.library(),
      refresh: () => api.refreshLibrary(),
      show: (view, reached) => {
        setLibrary((now) => (now && sameLibrary(now, view) ? now : view));
        setError(null);
        if (reached) setRefreshed((n) => n + 1);
      },
      fail: (e) => setError(kidMessage(e)),
    });
    keeper.current = k;
    void k.start();
    const seen = () => document.visibilityState === 'visible';
    const tick = setInterval(() => seen() && k.look(), TICK_MS);
    const back = () => seen() && k.look(true);
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      k.stop();
      clearInterval(tick);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);

  useEffect(() => {
    if (keeper.current) keeper.current.paused = paused;
  }, [paused]);

  return { library, error, refreshed, ask: async () => keeper.current?.ask() };
}
