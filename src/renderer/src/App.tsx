import { useEffect, useState } from 'react';
import type { AppState, CardView, SourceView, SyncOutcome } from '@shared/ipc';
import { api, isAppError, kidMessage, unwrap } from './api';
import { AddKid } from './screens/AddKid';
import { Browse } from './screens/Browse';
import { CardPicker, CardProblemNotice, InsertCard, WhoseCard } from './screens/Cards';
import { GrownUps } from './screens/GrownUps';
import { PutCardBack, SyncResult } from './screens/SyncScreen';
import { PickKid } from './screens/PickKid';
import { GrownUpsGate } from './screens/PinPad';
import { SourceSetup } from './screens/SourceSetup';
import { useCards } from './useCards';

type Screen = 'auto' | 'grown-ups' | 'source' | 'add-kid' | 'look-around' | 'not-now';

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [screen, setScreen] = useState<Screen>('auto');
  const [toast, setToast] = useState<string | null>(null);
  /** The source being changed on the 'source' screen; null = adding one. */
  const [editing, setEditing] = useState<SourceView | null>(null);
  /** The card chosen under "Which card?", so a new one gets its owner question next. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  /** Kept here: a card that comes and goes takes the card's own screens away with it. */
  const [failing, setFailing] = useState<SyncOutcome | null>(null);
  const cards = useCards();

  const reload = async (next: Screen = 'auto') => {
    setState(await api.getState());
    setScreen(next);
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
        if (e.outcome.status === 'card-failing') setFailing(e.outcome);
        void api.getState().then(setState);
      }),
    [],
  );

  // Exactly one card that belongs to a kid on this computer: go straight to it.
  const autoCard =
    cards?.length === 1 &&
    cards[0]!.cardId &&
    cards[0]!.localProfileId &&
    !cards[0]!.problems.length
      ? cards[0]!
      : null;
  useEffect(() => {
    if (
      !autoCard ||
      !state?.sources.length ||
      state.activeCardVolumeId === autoCard.volumeId ||
      screen !== 'auto'
    )
      return;
    let live = true;
    void api
      .selectCard(autoCard.volumeId)
      .then(() => api.getState().then((s) => live && setState(s)));
    return () => {
      live = false;
    };
  }, [autoCard, state?.sources.length, state?.activeCardVolumeId, screen]);

  if (!state || !cards) return <p className="muted panel">Starting…</p>;

  if (failing) return <SyncResult outcome={failing} onDone={() => setFailing(null)} />;

  if (screen === 'source' || !state.sources.length) {
    return (
      <GrownUpsGate onCancel={() => setScreen('auto')}>
        <SourceSetup
          first={!state.sources.length}
          source={editing ?? undefined}
          onDone={() => reload(state.profiles.length ? 'grown-ups' : 'auto')}
          onCancel={state.sources.length ? () => setScreen('grown-ups') : undefined}
        />
      </GrownUpsGate>
    );
  }
  if (screen === 'add-kid' || state.profiles.length === 0) {
    return (
      <GrownUpsGate onCancel={() => setScreen('auto')}>
        <AddKid
          sources={state.sources}
          onDone={() => reload()}
          onCancel={state.profiles.length ? () => setScreen('grown-ups') : undefined}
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
          onChanged={() => reload('grown-ups')}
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

  if (activeProfile && (activeCard || screen === 'look-around')) {
    return (
      <>
        {toast && <Toast text={toast} onDone={() => setToast(null)} />}
        <Browse
          profile={activeProfile}
          card={activeCard}
          onSwitchKid={() => {
            setPickedId(null);
            void reload(activeCard ? 'not-now' : 'look-around').then(() =>
              setState((s) => s && { ...s, activeProfileId: null, activeCardVolumeId: null }),
            );
          }}
          onEject={async (card: CardView) => {
            try {
              await unwrap(api.ejectCard(card.volumeId));
              setPickedId(null);
              setToast('You can take the card out now! 👋');
              await reload('not-now');
            } catch (err) {
              setToast(isAppError(err) ? kidMessage(err) : String(err));
            }
          }}
        />
      </>
    );
  }

  if (screen === 'look-around') {
    return (
      <PickKid
        profiles={state.profiles}
        onGrownUps={() => setScreen('grown-ups')}
        onPick={async (id) => {
          await unwrap(api.setActiveProfile(id));
          await reload('look-around');
        }}
      />
    );
  }

  const insert = (
    <>
      {toast && <Toast text={toast} onDone={() => setToast(null)} />}
      <InsertCard
        onLookAround={() => setScreen('look-around')}
        onGrownUps={() => setScreen('grown-ups')}
      />
    </>
  );

  const restore = async (card: CardView) => {
    await unwrap(api.restoreCard(card.volumeId));
    await reload();
  };

  const picker = (
    <CardPicker
      cards={cards}
      onPick={async (card) => {
        if (card.cardId && card.localProfileId) await unwrap(api.selectCard(card.volumeId));
        setPickedId(card.volumeId);
        await reload('auto');
      }}
      onLookAround={() => setScreen('look-around')}
      onGrownUps={() => setScreen('grown-ups')}
    />
  );

  if (cards.length === 0 || screen === 'not-now') {
    return cards.length ? picker : insert;
  }

  const card = cards.length === 1 ? cards[0]! : cards.find((c) => c.volumeId === pickedId);
  if (!card) return picker;
  if (card.problems.length)
    return (
      <CardProblemNotice
        card={card}
        onOpen={async () => {
          await unwrap(api.openCard(card.volumeId));
        }}
        onRestore={() => restore(card)}
        onLookAround={() => setScreen('look-around')}
        onGrownUps={() => setScreen('grown-ups')}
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
      />
    );
  if (!card.localProfileId) {
    return (
      <main className="panel panel--center">
        <h1>{card.owner?.name}'s card</h1>
        <p>This kid isn't set up on this computer yet. Ask a grown-up to add them.</p>
        <button className="link" onClick={() => setScreen('grown-ups')}>
          Grown-ups
        </button>
      </main>
    );
  }
  return <p className="muted panel">Opening {card.owner?.name}'s card…</p>;
}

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
