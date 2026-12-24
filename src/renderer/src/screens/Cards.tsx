import { useState } from 'react';
import type { CardProblem, CardView, ProfileView } from '@shared/ipc';
import { AVATARS, api, isAppError, kidMessage, unwrap } from '../api';

const PROBLEM_TEXT: Record<CardProblem, string> = {
  'unsupported-fs':
    'This card uses a format the player may not read. A grown-up can format it as FAT32 or exFAT.',
  'read-only':
    'This card is locked. Slide the little lock switch on the side of the card and put it back in.',
  'too-big': 'This drive is too big to be a music card.',
  'not-mounted': 'The computer has not opened this card yet.',
  'system-volume': 'This is part of the computer, not a music card.',
  'not-removable': 'This is not a removable card.',
  virtual: 'This is not a real card.',
  'contains-app': 'This drive holds Tune Loader itself.',
  'newer-list':
    'This card was last used with a newer Tune Loader. Ask a grown-up to update Tune Loader on this computer.',
  'damaged-list': "The list of what's on this card is damaged. The music is still there.",
  unreadable: "Tune Loader can't read this card. Take it out, put it back in and try again.",
  'holds-music': "Your music library is on this drive, so it can't be used as a music card.",
  'music-unknown':
    "Tune Loader can't tell if your music library is on this drive. Ask a grown-up to connect the music folder once, or remove it in Grown-ups.",
};

export function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(bytes < 10e9 ? 1 : 0)} GB`;
}

/** "Put your music card in!" (PLAN §4.2 step 1), plus browse-only and grown-ups exits. */
export function InsertCard({
  onLookAround,
  onGrownUps,
}: {
  onLookAround: () => void;
  onGrownUps: () => void;
}) {
  return (
    <main className="panel panel--center">
      <div className="hero" aria-hidden>
        💾➡️🎵
      </div>
      <h1>Put your music card in!</h1>
      <p className="muted">Use the card reader, or plug in your music player.</p>
      <div className="row row--center">
        <button className="button button--ghost" onClick={onLookAround}>
          Just look around
        </button>
      </div>
      <button className="link" onClick={onGrownUps}>
        Grown-ups
      </button>
    </main>
  );
}

/** Several cards (or cards with problems): one big tile each. */
export function CardPicker({
  cards,
  onPick,
  onLookAround,
  onGrownUps,
}: {
  cards: CardView[];
  onPick: (card: CardView) => void;
  onLookAround: () => void;
  onGrownUps: () => void;
}) {
  return (
    <main className="panel panel--center">
      <h1>Which card?</h1>
      <div className="kids">
        {cards.map((c) => (
          <button
            key={c.volumeId}
            className="kid"
            style={{ borderColor: c.owner?.color ?? '#999' }}
            onClick={() => onPick(c)}
            disabled={c.problems.length > 0}
          >
            <span className="kid__avatar">
              {c.owner ? (AVATARS[c.owner.avatar] ?? '🙂') : '💾'}
            </span>
            <span className="kid__name">{c.owner ? `${c.owner.name}'s card` : 'New card'}</span>
            <span className="muted">
              {c.label} · {gigabytes(c.sizeBytes)}
            </span>
            {c.problems.map((p) => (
              <span key={p} className="warning">
                {PROBLEM_TEXT[p]}
              </span>
            ))}
          </button>
        ))}
      </div>
      <div className="row row--center">
        <button className="button button--ghost" onClick={onLookAround}>
          Just look around
        </button>
      </div>
      <button className="link" onClick={onGrownUps}>
        Grown-ups
      </button>
    </main>
  );
}

/** "New card! Whose card is this?" (PLAN §3.4). */
export function WhoseCard({
  card,
  profiles,
  onClaimed,
  onCancel,
}: {
  card: CardView;
  profiles: ProfileView[];
  onClaimed: () => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="panel panel--center">
      <h1>New card! Whose card is this?</h1>
      <p className="muted">
        {card.label} · {gigabytes(card.sizeBytes)}
      </p>
      <div className="kids">
        {profiles.map((p) => (
          <button
            key={p.id}
            className="kid"
            style={{ borderColor: p.color }}
            disabled={busy || !p.signedIn}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await unwrap(api.claimCard(card.volumeId, p.id));
                onClaimed();
              } catch (err) {
                setError(isAppError(err) ? kidMessage(err) : String(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            <span className="kid__avatar">{AVATARS[p.avatar] ?? '🙂'}</span>
            <span className="kid__name">{p.name}</span>
          </button>
        ))}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="link" onClick={onCancel}>
        Not now
      </button>
    </main>
  );
}

export function CardProblemNotice({
  card,
  onOpen,
  onLookAround,
  onGrownUps,
}: {
  card: CardView;
  /** Mount the card (offered only when the computer didn't open it by itself). */
  onOpen?: () => Promise<void>;
  onLookAround: () => void;
  onGrownUps: () => void;
}) {
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const unmounted = card.problems.includes('not-mounted');
  return (
    <main className="panel panel--center">
      <h1>
        {card.problems.includes('newer-list')
          ? 'Tune Loader needs an update'
          : unmounted
            ? 'Found a card!'
            : "This card can't be used yet"}
      </h1>
      {card.problems.map((p) => (
        <p key={p} className="warning">
          {PROBLEM_TEXT[p]}
        </p>
      ))}
      {unmounted && onOpen && (
        <button
          className="button button--go"
          disabled={opening}
          onClick={() => {
            setOpening(true);
            setFailed(false);
            void onOpen()
              .catch(() => setFailed(true))
              .finally(() => setOpening(false));
          }}
        >
          {opening ? 'Opening…' : '📂 Open card'}
        </button>
      )}
      {failed && <p className="warning">That didn't work. Ask a grown-up to help.</p>}
      <div className="row row--center">
        <button className="button button--ghost" onClick={onLookAround}>
          Just look around
        </button>
      </div>
      <button className="link" onClick={onGrownUps}>
        Grown-ups
      </button>
    </main>
  );
}
