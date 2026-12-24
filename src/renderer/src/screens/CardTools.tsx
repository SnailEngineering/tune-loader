import { useState } from 'react';
import type { CardView, ProfileView } from '@shared/ipc';
import { AVATARS, api, isAppError, parentMessage, unwrap } from '../api';
import { PROBLEM_TEXT, cardName } from './Cards';

/** Grown-ups: the cards that are in, and help for one the kid's screens can't fix. */
export function CardTools({ cards, profiles }: { cards: CardView[]; profiles: ProfileView[] }) {
  if (!cards.length) return null;
  return (
    <>
      <h2>Cards</h2>
      <ul className="plainlist">
        {cards.map((c) => (
          <CardRow key={c.volumeId} card={c} profiles={profiles} />
        ))}
      </ul>
    </>
  );
}

function CardRow({ card, profiles }: { card: CardView; profiles: ProfileView[] }) {
  /** Setting up again: first whose card, then "are you sure?". */
  const [step, setStep] = useState<'idle' | 'who' | ProfileView>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const damaged = card.problems.includes('damaged-list');

  const run = async (action: () => Parameters<typeof unwrap>[0]) => {
    setBusy(true);
    setError(null);
    try {
      await unwrap(action());
    } catch (err) {
      setError(isAppError(err) ? parentMessage(err) : String(err));
    }
    setBusy(false);
    setStep('idle');
  };

  return (
    <li className="row">
      <span>
        {cardName(card, profiles)} <span className="muted">{card.label}</span>
      </span>
      {card.problems.map((p) => (
        <span key={p} className="muted">
          {PROBLEM_TEXT[p]}
        </span>
      ))}
      {damaged && card.restorable && step === 'idle' && (
        <button
          className="button"
          disabled={busy}
          onClick={() => void run(() => api.restoreCard(card.volumeId))}
        >
          {`Bring back ${card.restorable.name}'s list`}
        </button>
      )}
      {damaged && step === 'idle' && (
        <button className="button button--ghost" disabled={busy} onClick={() => setStep('who')}>
          Set up as a new card
        </button>
      )}
      {damaged && step === 'who' && (
        <div className="row" role="group" aria-label="Whose card is this?">
          <span>Whose card is this?</span>
          {profiles.map((p) => (
            <button
              key={p.id}
              className="button button--ghost"
              disabled={!p.signedIn}
              onClick={() => setStep(p)}
            >
              {AVATARS[p.avatar] ?? '🙂'} {p.name}
            </button>
          ))}
          <button className="link" onClick={() => setStep('idle')}>
            No, go back
          </button>
        </div>
      )}
      {damaged && typeof step === 'object' && (
        <div className="row">
          <span>
            Set this up as a new card for {step.name}? The music on it stays, but shows under “Other
            stuff”.
          </span>
          <button
            className="button"
            disabled={busy}
            onClick={() => void run(() => api.startCardOver(card.volumeId, step.id))}
          >
            Yes, set it up
          </button>
          <button className="button button--ghost" disabled={busy} onClick={() => setStep('idle')}>
            No, go back
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </li>
  );
}
