import { useState } from 'react';
import type { CardProblem, CardView, ProfileView } from '@shared/ipc';
import { AVATARS, api, isAppError, kidMessage, unwrap } from '../api';
import { canTakeOut, ignoredNote, kindOf, ownerOf } from '../cardChoice';
import { GrownUpsButton } from '../components/GrownUpsButton';
import { CardIcon, NoteIcon } from '../components/icons';
import { count, size } from '../words';

export const PROBLEM_TEXT: Record<CardProblem, string> = {
  'unsupported-fs':
    'This card uses a format the player may not read. A grown-up can format it as FAT32 or exFAT.',
  'read-only':
    'This card is locked. Slide the little lock switch on the side of the card and put it back in.',
  'too-big':
    'This drive is too big to be a music card. A grown-up can allow bigger ones in Settings.',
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

type ExitProps = { onLookAround: () => void; onGrownUps: () => void };

/** The way out of a screen about a card: no card screen is a dead end. */
export function Exits({ onLookAround, onGrownUps }: ExitProps) {
  return (
    <>
      <div className="row row--center">
        <button className="button button--ghost" onClick={onLookAround}>
          Just look around
        </button>
      </div>
      <GrownUpsButton onClick={onGrownUps} />
    </>
  );
}

/** "Put your music card in!" (PLAN §4.2 step 1), plus browse-only and grown-ups exits. */
export function InsertCard({
  ignored = [],
  onOpen,
  ...exits
}: ExitProps & {
  /** Drives that are in but can't be cards. */
  ignored?: CardView[];
  /** Open the card that is in (ejected and left there, or never opened). */
  onOpen?: () => void;
}) {
  return (
    <main className="panel panel--center">
      <div className="hero" aria-hidden>
        <CardIcon /> → <NoteIcon />
      </div>
      <h1>Put your music card in!</h1>
      <p className="muted">Use the card reader, or plug in your music player.</p>
      {ignored.map((c) => (
        <p key={c.volumeId} className="muted">
          {ignoredNote(c)}
        </p>
      ))}
      {onOpen && (
        <button className="button button--go" onClick={onOpen}>
          📂 Open the card that's in
        </button>
      )}
      <Exits {...exits} />
    </main>
  );
}

/** What the picker calls a card. */
export function cardName(c: CardView, kids: ProfileView[] = []): string {
  const name = ownerOf(c, kids)?.name ?? c.restorable?.name;
  if (name) return `${name}'s card`;
  // "New card" only for one that can be made a card now.
  return c.problems.length ? c.label || 'A card' : 'New card';
}

/** Several cards (or cards with problems): one big tile each. */
export function CardPicker({
  cards,
  profiles,
  onPick,
  onTakeOut,
  onLookAround,
  onGrownUps,
}: {
  cards: CardView[];
  profiles: ProfileView[];
  onPick: (card: CardView) => void;
  onTakeOut: () => void;
  onLookAround: () => void;
  onGrownUps: () => void;
}) {
  return (
    <main className="panel panel--center">
      <h1>Which card?</h1>
      <div className="kids kids--cards">
        {cards.map((c) => (
          <button
            key={c.volumeId}
            className="kid"
            style={{ borderColor: ownerOf(c, profiles)?.color ?? '#999' }}
            onClick={() => onPick(c)}
            // Anything wrong that can be put right has a screen of its own.
            disabled={kindOf(c) === 'ignore'}
          >
            <span className="kid__avatar">
              {c.owner ? (AVATARS[ownerOf(c, profiles)!.avatar] ?? '🙂') : <CardIcon />}
            </span>
            <span className="kid__name">{cardName(c, profiles)}</span>
            <span className="muted">
              {/* Not twice, when the label is all the drive can be called. */}
              {cardName(c, profiles) === c.label ? '' : `${c.label} · `}
              <span className="nowrap">{size(c.sizeBytes)}</span>
            </span>
            {c.problems.map((p) => (
              <span key={p} className="warning">
                {PROBLEM_TEXT[p]}
              </span>
            ))}
          </button>
        ))}
      </div>
      {canTakeOut(cards).length > 0 && (
        <button className="button button--ghost" onClick={onTakeOut}>
          ⏏ Take cards out
        </button>
      )}
      <Exits onLookAround={onLookAround} onGrownUps={onGrownUps} />
    </main>
  );
}

/** "Is this Ava's card?": bring its list back from this computer's copy. */
function RestoreOffer({ card, onRestore }: { card: CardView; onRestore: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { avatar, songs } = card.restorable!;
  return (
    <>
      <div className="hero" aria-hidden>
        {AVATARS[avatar] ?? '🙂'}
      </div>
      {songs > 0 && <p>Tune Loader remembers {count(songs, 'song')} on it.</p>}
      <button
        className="button button--go"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          void onRestore()
            .catch((err: unknown) => setError(isAppError(err) ? kidMessage(err) : String(err)))
            .finally(() => setBusy(false));
        }}
      >
        Yes, bring it back
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** "New card! Whose card is this?" (PLAN §3.4). */
export function WhoseCard({
  card,
  profiles,
  onClaimed,
  onRestore,
  onCancel,
  ...exits
}: ExitProps & {
  card: CardView;
  profiles: ProfileView[];
  onClaimed: () => void;
  onRestore: () => Promise<void>;
  onCancel: () => void;
}) {
  const [asNew, setAsNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (card.restorable && !asNew)
    return (
      <main className="panel panel--center">
        <h1>Is this {card.restorable.name}'s card?</h1>
        <div className="stack">
          <RestoreOffer card={card} onRestore={onRestore} />
          <button className="button button--ghost" onClick={() => setAsNew(true)}>
            No, it's a new card
          </button>
          <button className="link" onClick={onCancel}>
            Not now
          </button>
        </div>
        <Exits {...exits} />
      </main>
    );
  return (
    <main className="panel panel--center">
      <h1>New card! Whose card is this?</h1>
      <p className="muted">
        {card.label} · {size(card.sizeBytes)}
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
            {!p.signedIn && <span className="muted">Needs a grown-up</span>}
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
      <Exits {...exits} />
    </main>
  );
}

export function CardProblemNotice({
  card,
  onOpen,
  onRestore,
  onLookAround,
  onGrownUps,
}: {
  card: CardView;
  /** Mount the card (offered only when the computer didn't open it by itself). */
  onOpen?: () => Promise<void>;
  onRestore: () => Promise<void>;
  onLookAround: () => void;
  onGrownUps: () => void;
}) {
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const unmounted = card.problems.includes('not-mounted');
  const damaged = card.problems.includes('damaged-list');
  const offer = damaged ? card.restorable : null;
  return (
    <main className="panel panel--center">
      <h1>
        {offer
          ? `Is this ${offer.name}'s card?`
          : card.problems.includes('newer-list')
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
      {offer && <RestoreOffer card={card} onRestore={onRestore} />}
      {damaged && !offer && <p>Ask a grown-up to open Grown-ups and set this card up again.</p>}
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
      <Exits onLookAround={onLookAround} onGrownUps={onGrownUps} />
    </main>
  );
}
