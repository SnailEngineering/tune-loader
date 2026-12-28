import { useEffect, useState, useRef } from 'react';
import type {
  AppError,
  AppState,
  CardView,
  EjectResult,
  SourceView,
  SyncOutcome,
} from '@shared/ipc';
import { api, isAppError, kidMessage, unwrap } from './api';
import { AddKid } from './screens/AddKid';
import { Browse } from './screens/Browse';
import { canTakeOut, choose, kindOf, newlyInserted, ownerOf } from './cardChoice';
import { CardPicker, CardProblemNotice, Exits, InsertCard, WhoseCard } from './screens/Cards';
import { GrownUps } from './screens/GrownUps';
import { PutCardBack, SyncResult } from './screens/SyncScreen';
import { PickKid } from './screens/PickKid';
import { GrownUpsGate } from './screens/PinPad';
import { SourceSetup } from './screens/SourceSetup';
import { TakeOutCards } from './screens/TakeOutCards';
import { useCards } from './useCards';

type Screen = 'auto' | 'grown-ups' | 'source' | 'add-kid' | 'first-kid' | 'look-around' | 'not-now';

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [screen, setScreen] = useState<Screen>('auto');
  const ejecting = useRef(false);
  /** "What are you taking out?" is open. */
  const [takingOut, setTakingOut] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  /** The source being changed on the 'source' screen; null = adding one. */
  const [editing, setEditing] = useState<SourceView | null>(null);
  /** The card chosen under "Which card?", so a new one gets its owner question next. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  /** Kept here: a card that comes and goes takes the card's own screens away with it. */
  const [failing, setFailing] = useState<SyncOutcome | null>(null);
  const cards = useCards();
  /** Where "Back" from looking around goes. */
  const [before, setBefore] = useState<Screen>('auto');
  /** Why a card didn't open. It goes with that view of the card: any change tries again. */
  const [openError, setOpenError] = useState<{ card: CardView; error: AppError } | null>(null);
  const [attempt, setAttempt] = useState(0);

  // A card put in while looking around, or after "not now", gets opened.
  const [seen, setSeen] = useState(cards);
  if (cards !== seen) {
    setSeen(cards);
    const before = seen?.map((c) => c.volumeId);
    const waiting = screen === 'look-around' || screen === 'not-now';
    if (takingOut && !canTakeOut(cards ?? []).length) setTakingOut(false);
    if (cards && before && waiting && newlyInserted(before, cards).length) {
      setTakingOut(false);
      setPickedId(null);
      setScreen('auto');
    }
  }

  const reload = async (next: Screen = 'auto') => {
    setState(await api.getState());
    setScreen(next);
  };

  /** After something a grown-up did. It can take a while: if they have left, they stay where they are. */
  const moveOn = async (next: Screen) => {
    setState(await api.getState());
    setScreen((now) => (now === screen ? next : now));
  };

  // Main may change the active card/kid when cards come and go: re-read state on every change.
  useEffect(() => {
    let live = true;
    void api.getState().then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [cards]);

  // A finished sync may leave main waiting for a pulled card: re-read state.
  useEffect(
    () =>
      api.onSyncEvent((e) => {
        if (e.type !== 'finished') return;
        if (e.outcome.status === 'card-failing') {
          setFailing(e.outcome);
          void api.sawLoad();
        }
        void api.getState().then(setState);
      }),
    [],
  );

  // The one card in question, when it belongs to a kid on this computer: go straight to it.
  const choice = cards ? choose(cards, pickedId) : null;
  const chosen = choice?.card;
  const autoCard =
    chosen && kindOf(chosen) === 'ready' && chosen.cardId && chosen.localProfileId ? chosen : null;
  useEffect(() => {
    if (
      !autoCard ||
      !state?.sources.length ||
      state.activeCardVolumeId === autoCard.volumeId ||
      screen !== 'auto'
    )
      return;
    let live = true;
    void unwrap(api.selectCard(autoCard.volumeId))
      .then(() => api.getState())
      .then((s) => live && setState(s))
      .catch((err: unknown) => live && setOpenError({ card: autoCard, error: appError(err) }));
    return () => {
      live = false;
    };
  }, [autoCard, state?.sources.length, state?.activeCardVolumeId, screen, attempt]);

  // Lock on the way to any kid's screen, whichever way that was, and when the window opens again.
  const grownUps =
    ['source', 'add-kid', 'first-kid', 'grown-ups'].includes(screen) ||
    !state?.sources.length ||
    !state.profiles.length;
  const kidsTurn = !!state && !grownUps;
  useEffect(() => {
    if (kidsTurn) void api.lockParent();
  }, [kidsTurn]);

  if (!state || !cards || !choice) return <p className="muted panel">Starting…</p>;

  if (failing) return <SyncResult outcome={failing} onDone={() => setFailing(null)} />;

  if (screen === 'source' || !state.sources.length) {
    return (
      <GrownUpsGate onCancel={() => setScreen('auto')}>
        <SourceSetup
          first={!state.sources.length}
          lost={state.settingsLost}
          source={editing ?? undefined}
          onDone={() => moveOn(state.profiles.length ? 'grown-ups' : 'auto')}
          onCancel={state.sources.length ? () => setScreen('grown-ups') : undefined}
        />
      </GrownUpsGate>
    );
  }
  // Stay on the first kid's page until it is done with: the kid is there before it has had its say.
  if (!state.profiles.length && screen !== 'first-kid') setScreen('first-kid');
  if (screen === 'add-kid' || screen === 'first-kid' || !state.profiles.length) {
    return (
      <GrownUpsGate onCancel={() => setScreen('auto')}>
        <AddKid
          sources={state.sources}
          kids={state.profiles}
          // Back where they came from; after the first kid, on to the cards.
          onDone={() => moveOn(screen === 'add-kid' ? 'grown-ups' : 'auto')}
          onCancel={screen === 'add-kid' ? () => setScreen('grown-ups') : undefined}
          // With no kid yet there is no Grown-ups page to put a wrong source right on.
          onOtherSource={
            screen === 'add-kid'
              ? undefined
              : () => {
                  setEditing(null);
                  setScreen('source');
                }
          }
        />
      </GrownUpsGate>
    );
  }
  if (screen === 'grown-ups') {
    return (
      <GrownUpsGate onCancel={() => setScreen('auto')}>
        <GrownUps
          state={state}
          cards={cards}
          onChanged={() => moveOn('grown-ups')}
          onAddKid={() => setScreen('add-kid')}
          onSource={(source) => {
            setEditing(source ?? null);
            setScreen('source');
          }}
          onDone={() => setScreen('auto')}
        />
      </GrownUpsGate>
    );
  }

  const activeCard = cards.find((c) => c.volumeId === state.activeCardVolumeId) ?? null;
  const activeProfile = state.profiles.find((p) => p.id === state.activeProfileId) ?? null;

  if (!activeCard && (state.sync.waitingFor || state.sync.running)) {
    return (
      <PutCardBack
        name={state.sync.waitingFor?.name ?? null}
        onStop={async () => {
          await api.cancelSync();
          await reload('auto');
        }}
      />
    );
  }

  /** One result per card. The screen moves on once the card being worked on is out. */
  const eject = async (out: CardView[]): Promise<EjectResult[]> => {
    // A second press while the first is at it would only report a card that is gone.
    if (ejecting.current) return [];
    ejecting.current = true;
    try {
      const results = await unwrap(api.ejectCards(out.map((c) => c.volumeId))).catch(
        (err: unknown): EjectResult[] =>
          out.map((c) => ({ volumeId: c.volumeId, error: appError(err) })),
      );
      const gone = results.filter((r) => !r.error).map((r) => r.volumeId);
      if (gone.length === out.length) {
        setTakingOut(false);
        setToast(
          gone.length > 1
            ? 'All safe! You can take them out now! 👋'
            : 'You can take the card out now! 👋',
        );
      }
      if (gone.length && (!activeCard || gone.includes(activeCard.volumeId))) {
        setPickedId(null);
        await reload('not-now');
      }
      return results;
    } finally {
      ejecting.current = false;
    }
  };

  const openTakeOut = () => {
    setToast(null);
    setTakingOut(true);
  };

  const notice = (
    <>
      {toast && <Toast text={toast} onDone={() => setToast(null)} />}
      {takingOut && (
        <TakeOutCards
          cards={canTakeOut(cards)}
          profiles={state.profiles}
          onEject={eject}
          onClose={() => setTakingOut(false)}
        />
      )}
    </>
  );

  if (activeProfile && (activeCard || screen === 'look-around')) {
    return (
      <>
        {notice}
        <Browse
          key={activeProfile.id}
          profile={activeProfile}
          card={activeCard}
          options={state.options}
          onSwitchKid={() => {
            setPickedId(null);
            void reload(activeCard ? 'not-now' : 'look-around').then(() =>
              setState((s) => s && { ...s, activeProfileId: null, activeCardVolumeId: null }),
            );
          }}
          // Alone, a card just goes; with more in, ask which.
          onEject={(card: CardView) => {
            if (canTakeOut(cards).length > 1) openTakeOut();
            else
              void eject([card]).then(([r]) => {
                if (r?.error) setToast(kidMessage(r.error));
              });
          }}
        />
      </>
    );
  }

  const shout = (err: unknown) => setToast(kidMessage(appError(err)));
  const exits = {
    onLookAround: () => {
      setBefore(screen === 'not-now' ? 'not-now' : 'auto');
      setScreen('look-around');
    },
    onGrownUps: () => setScreen('grown-ups'),
  };

  if (screen === 'look-around') {
    return (
      <>
        {notice}
        <PickKid
          profiles={state.profiles}
          onGrownUps={exits.onGrownUps}
          onBack={() => setScreen(before)}
          onPick={(id) =>
            void unwrap(api.setActiveProfile(id))
              .then(() => reload('look-around'))
              .catch(shout)
          }
        />
      </>
    );
  }

  const insert = (onOpen?: () => void) => (
    <>
      {notice}
      <InsertCard ignored={choice.ignored} onOpen={onOpen} {...exits} />
    </>
  );

  const restore = async (card: CardView) => {
    await unwrap(api.restoreCard(card.volumeId));
    await reload();
  };

  const picker = (
    <>
      {notice}
      <CardPicker
        onTakeOut={openTakeOut}
        cards={cards}
        profiles={state.profiles}
        onPick={async (card) => {
          if (kindOf(card) === 'ready' && card.cardId && card.localProfileId) {
            try {
              await unwrap(api.selectCard(card.volumeId));
            } catch (err) {
              setOpenError({ card, error: appError(err) });
            }
          }
          setPickedId(card.volumeId);
          await reload('auto');
        }}
        {...exits}
      />
    </>
  );

  if (screen === 'not-now') {
    const usable = cards.filter((c) => kindOf(c) !== 'ignore');
    if (usable.length !== 1 || kindOf(usable[0]!) !== 'closed')
      return usable.length ? picker : insert();
    return insert(
      () =>
        void unwrap(api.openCard(usable[0]!.volumeId))
          .then(() => reload('auto'))
          .catch(shout),
    );
  }

  if (choice.show === 'insert') return insert();
  const card = choice.card;
  if (!card) return picker;
  if (card.problems.length)
    return (
      <CardProblemNotice
        card={card}
        onOpen={async () => {
          await unwrap(api.openCard(card.volumeId));
        }}
        onRestore={() => restore(card)}
        {...exits}
      />
    );
  if (!card.cardId)
    return (
      <WhoseCard
        key={card.volumeId}
        card={card}
        profiles={state.profiles}
        onClaimed={() => reload()}
        onRestore={() => restore(card)}
        onCancel={() => {
          setPickedId(null);
          setScreen('not-now');
        }}
        {...exits}
      />
    );
  if (!card.localProfileId) {
    return (
      <main className="panel panel--center">
        <h1>{card.owner?.name}'s card</h1>
        <p>This kid isn't set up on this computer yet. Ask a grown-up to add them.</p>
        <Exits {...exits} />
      </main>
    );
  }
  const ownerName = ownerOf(card, state.profiles)?.name;
  if (openError?.card === card) {
    const signIn = openError.error.code === 'unauthorized';
    return (
      <main className="panel panel--center" role="alert">
        <h1>{ownerName}'s card</h1>
        {signIn ? (
          <p>This card opened, but {ownerName} needs to sign in again. Ask a grown-up.</p>
        ) : (
          <>
            <p>{kidMessage(openError.error)}</p>
            <button
              className="button button--go"
              onClick={() => {
                setOpenError(null);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </button>
          </>
        )}
        <Exits {...exits} />
      </main>
    );
  }
  return (
    <main className="panel panel--center">
      <p className="muted">Opening {ownerName}'s card…</p>
      <Exits {...exits} />
    </main>
  );
}

const appError = (err: unknown): AppError =>
  isAppError(err) ? err : { code: 'internal', message: String(err) };

function Toast({ text, onDone }: { text: string; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 5000);
    return () => clearTimeout(t);
  }, [onDone]);
  return (
    <div className="toast" role="status">
      {text}
    </div>
  );
}
