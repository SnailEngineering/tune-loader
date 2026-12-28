import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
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
import { wontFit } from './pickText';

export interface CardCtx {
  contents: CardContentsView | null;
  /** Selection key by item id, for quick "is it on my card?" checks. */
  status: (id: string) => 'on' | 'adding' | 'unfinished' | 'removing' | null;
  /** The pick itself, for its own words. */
  pick: (id: string) => CardSelectionView | undefined;
  toggle: (input: SelectionInput) => Promise<void>;
  /** This pick is being changed: its button waits. */
  checking: (id: string) => boolean;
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
  /**
   * What went wrong last; a new `id` each time, so the same words are said again.
   * `about` is the item it concerns.
   */
  error: { text: string; id: number; about?: string } | null;
  /** The message has been read, or is about another page. */
  dismissError: () => void;
}

const Ctx = createContext<CardCtx | null>(null);

export function useCard(): CardCtx | null {
  return useContext(Ctx);
}

export function CardProvider({ card, children }: { card: CardView | null; children: ReactNode }) {
  const [contents, setContents] = useState<CardContentsView | null>(null);
  const [error, setError] = useState<CardCtx['error']>(null);
  const errors = useRef(0);
  const fail = (text: string, about?: string) => setError({ text, id: ++errors.current, about });
  // The ref stops a second press before React has drawn the first.
  const asking = useRef(new Set<string>());
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set());
  const [unreadable, setUnreadable] = useState(false);
  const [sync, setSync] = useState<CardCtx['sync']>({
    running: false,
    progress: null,
    outcome: null,
  });
  const volumeId = card?.volumeId ?? null;
  const cardId = card?.cardId ?? null;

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
    void api.getState().then(({ sync: now, lastLoad }) => {
      if (!live) return;
      // A sync may already be running (resumed after the card came back).
      if (now.running)
        setSync((cur) =>
          cur.running ? cur : { running: true, progress: now.progress, outcome: null },
        );
      // Or one ended while nothing here could say how: the window was closed, or had crashed.
      else if (cardId && lastLoad?.missedOn === cardId) {
        setSync((cur) =>
          cur.running ? cur : { running: false, progress: null, outcome: lastLoad.outcome },
        );
        void api.sawLoad();
      }
    });
    return () => {
      live = false;
    };
  }, [volumeId, cardId]);

  useEffect(
    () =>
      api.onSyncEvent((e: SyncEvent) => {
        if (e.type === 'progress') setSync({ running: true, progress: e.progress, outcome: null });
        else {
          setSync({ running: false, progress: null, outcome: e.outcome });
          void api.sawLoad();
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
      if (asking.current.has(input.id)) return;
      asking.current.add(input.id);
      setChecking(new Set(asking.current));
      try {
        setContents(await unwrap(api.setSelection(input)));
        // Another pick going on doesn't answer what was said about this one.
        setError((e) => (e && input.on && e.about !== input.id ? e : null));
      } catch (err) {
        if (isAppError(err) && err.code === 'card-full') fail(wontFit(input.name), input.id);
        else fail(isAppError(err) ? kidMessage(err) : String(err), input.id);
      } finally {
        asking.current.delete(input.id);
        setChecking(new Set(asking.current));
      }
    },
    checking: (id) => checking.has(id),
    sync,
    startSync: async () => {
      try {
        setSync({
          running: true,
          progress: { phase: 'preparing', filesDone: 0, filesTotal: 0 },
          outcome: null,
        });
        setError(null);
        await unwrap(api.startSync());
      } catch (err) {
        setSync({ running: false, progress: null, outcome: null });
        fail(isAppError(err) ? kidMessage(err) : String(err));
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
    dismissError: () => setError(null),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
