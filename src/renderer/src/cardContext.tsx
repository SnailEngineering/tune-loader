import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type {
  CardContentsView,
  CardSelectionView,
  CardView,
  SelectionInput,
  SyncEvent,
  SyncOutcome,
  SyncProgressView,
} from '@shared/ipc';
import { api, isAppError, kidMessage, unwrap } from './api';

export interface CardCtx {
  contents: CardContentsView | null;
  /** Selection key by item id, for quick "is it on my card?" checks. */
  status: (id: string) => 'on' | 'adding' | 'unfinished' | 'removing' | null;
  /** The pick itself, for its own words. */
  pick: (id: string) => CardSelectionView | undefined;
  toggle: (input: SelectionInput) => Promise<void>;
  sync: { running: boolean; progress: SyncProgressView | null; outcome: SyncOutcome | null };
  startSync: () => Promise<void>;
  cancelSync: () => void;
  dismissOutcome: () => void;
  /** Ask the source whether any picks have changed since they were loaded. */
  check: () => Promise<void>;
  /** Re-read the card's contents (after a change made outside `toggle`). */
  refresh: () => Promise<void>;
  /** The card's contents couldn't be read. */
  unreadable: boolean;
  error: string | null;
}

const Ctx = createContext<CardCtx | null>(null);

export function useCard(): CardCtx | null {
  return useContext(Ctx);
}

export function CardProvider({ card, children }: { card: CardView | null; children: ReactNode }) {
  const [contents, setContents] = useState<CardContentsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [sync, setSync] = useState<CardCtx['sync']>({
    running: false,
    progress: null,
    outcome: null,
  });
  const volumeId = card?.volumeId ?? null;

  const reload = useCallback(async () => {
    const r = await api.cardContents();
    if (r.ok) setContents(r.value);
    setUnreadable(!r.ok);
  }, []);

  useEffect(() => {
    if (!volumeId) return;
    let live = true;
    void api.cardContents().then((r) => {
      if (!live) return;
      if (r.ok) setContents(r.value);
      setUnreadable(!r.ok);
    });
    // A sync may already be running (resumed after the card came back).
    void api
      .getState()
      .then(
        (s) =>
          live &&
          s.sync.running &&
          setSync((cur) =>
            cur.running ? cur : { running: true, progress: s.sync.progress, outcome: null },
          ),
      );
    return () => {
      live = false;
    };
  }, [volumeId]);

  useEffect(
    () =>
      api.onSyncEvent((e: SyncEvent) => {
        if (e.type === 'progress') setSync({ running: true, progress: e.progress, outcome: null });
        else {
          setSync({ running: false, progress: null, outcome: e.outcome });
          void reload();
        }
      }),
    [reload],
  );

  if (!card) return <Ctx.Provider value={null}>{children}</Ctx.Provider>;

  const byId = new Map((contents?.selections ?? []).map((s) => [s.id, s]));
  const value: CardCtx = {
    contents,
    status: (id) => {
      const s = byId.get(id);
      if (!s) return null;
      if (s.pending === 'finish' || s.pending === 'update') return 'unfinished';
      return s.pending === 'add' ? 'adding' : s.pending === 'remove' ? 'removing' : 'on';
    },
    pick: (id) => byId.get(id),
    toggle: async (input) => {
      try {
        setContents(await unwrap(api.setSelection(input)));
        setError(null);
      } catch (err) {
        setError(isAppError(err) ? kidMessage(err) : String(err));
      }
    },
    sync,
    startSync: async () => {
      try {
        setSync({
          running: true,
          progress: { phase: 'preparing', filesDone: 0, filesTotal: 0 },
          outcome: null,
        });
        await unwrap(api.startSync());
      } catch (err) {
        setSync({ running: false, progress: null, outcome: null });
        setError(isAppError(err) ? kidMessage(err) : String(err));
      }
    },
    cancelSync: () => void api.cancelSync(),
    dismissOutcome: () => setSync((s) => ({ ...s, outcome: null })),
    check: async () => {
      const r = await api.checkPicks();
      if (r.ok && r.value?.volumeId === volumeId) setContents(r.value);
    },
    refresh: reload,
    unreadable,
    error,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
