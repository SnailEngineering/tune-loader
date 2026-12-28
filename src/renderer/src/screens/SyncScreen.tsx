import { useState, type ReactNode } from 'react';
import type { SyncOutcome, SyncProgressView } from '@shared/ipc';
import { kidMessage } from '../api';
import { BookIcon, CardIcon, NoteIcon } from '../components/icons';
import { couldNotCopy, loadingNow, progressLines } from '../loadText';
import { size, tracks } from '../words';

export function SyncProgress({
  progress,
  onCancel,
}: {
  progress: SyncProgressView | null;
  onCancel: () => void;
}) {
  const pct = Math.round((progress?.fraction ?? 0) * 100);
  const { title, picture, book } = loadingNow(progress);
  const [stopping, setStopping] = useState(false);
  return (
    <main className="panel panel--center syncscreen">
      <div key={picture} className="hero hero--pop" aria-hidden>
        {picture}
      </div>
      {/* Only this is read out as it changes: not every song. */}
      <h1 aria-live="polite">{title}</h1>
      <div
        className="progress"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="progress__bar" style={{ width: `${pct}%` }} />
      </div>
      {progress &&
        progressLines(progress).map((line) => (
          <p key={line} className="muted">
            {line}
          </p>
        ))}
      {progress?.current && (
        <p>
          {book ? <BookIcon /> : <NoteIcon />} <strong>{progress.current.title}</strong>{' '}
          <span className="muted">from {progress.current.album}</span>
        </p>
      )}
      <p className="muted">Don't take the card out yet!</p>
      <button
        className="button button--ghost"
        disabled={stopping}
        onClick={() => {
          setStopping(true);
          onCancel();
        }}
      >
        {stopping ? 'Stopping…' : 'Stop'}
      </button>
    </main>
  );
}

const takenOff = (n: number) => `${n} taken off.`;

/** After these the card is fine and may well be wanted out. */
const MAY_TAKE_OUT: SyncOutcome['status'][] = ['cancelled', 'card-full', 'card-bad', 'server-lost'];

export function SyncResult({
  outcome,
  onDone,
  onTakeOut,
}: {
  outcome: SyncOutcome;
  onDone: () => void;
  /** Unset where there is no card to take out. */
  onTakeOut?: () => void;
}) {
  const books = 'what' in outcome && outcome.what === 'books';
  let icon: ReactNode = '🎉';
  let title = 'All done!';
  let lines: string[] = [];
  switch (outcome.status) {
    case 'done': {
      const parts = [];
      if (outcome.added) parts.push(`${tracks(outcome.added, outcome.what, 'new ')} on your card`);
      if (outcome.removed) parts.push(`${outcome.removed} taken off`);
      lines = parts.length ? parts : ['Your card already had everything.'];
      if (outcome.failed.length) {
        icon = '😅';
        title = 'Mostly done!';
      }
      if (outcome.notChecked) lines.push("Tune Loader couldn't double-check the card this time.");
      break;
    }
    case 'card-bad':
      icon = '🩹';
      title = `This card isn't keeping your ${books ? 'books' : 'music'}`;
      lines = [
        `Tune Loader checked, and ${tracks(outcome.failed.length, outcome.what)} didn't stay on the card.`,
        'Ask a grown-up for a new card. This one is probably worn out.',
      ];
      break;
    case 'card-full':
      icon = '📦';
      title = 'Your card got full';
      lines = [
        `${tracks(outcome.added, outcome.what)} fit${outcome.added === 1 ? 's' : ''}. Take something off to make room.`,
      ];
      break;
    case 'too-big':
      icon = '📦';
      title = "That won't fit";
      lines = [
        `You picked about ${size(outcome.shortByBytes)} too much. Take something off and try again.`,
        ...(outcome.removed ? [takenOff(outcome.removed)] : []),
      ];
      break;
    case 'cancelled':
      icon = '✋';
      title = 'Stopped';
      lines = [
        outcome.added
          ? `${tracks(outcome.added, outcome.what)} made it onto your card.`
          : 'Nothing changed.',
      ];
      break;
    case 'server-lost': {
      const signIn = outcome.error.code === 'unauthorized';
      icon = '📡';
      title = signIn
        ? 'Ask a grown-up to sign you in again'
        : `The ${books ? 'audiobook' : 'music'} computer stopped answering`;
      if (outcome.added)
        lines.push(`${tracks(outcome.added, outcome.what)} made it onto your card.`);
      if (outcome.removed) lines.push(takenOff(outcome.removed));
      if (!signIn) lines.push(kidMessage(outcome.error), "Load again when it's back.");
      break;
    }
    case 'card-lost':
      icon = <CardIcon />;
      title = 'Where did the card go?';
      lines = ['Put the card back in and loading will keep going.'];
      break;
    case 'card-failing':
      icon = '🩹';
      title = "This card isn't working";
      lines = [
        'Songs that are already on it are listed under My card.',
        'Ask a grown-up. It may be time for a new card.',
      ];
      break;
    case 'error':
      icon = '😕';
      title = 'Something went wrong';
      lines = [kidMessage(outcome.error)];
      break;
  }
  if ('failed' in outcome && outcome.failed.length && outcome.status !== 'card-bad')
    lines.push(couldNotCopy(outcome.failed));
  return (
    <main className="panel panel--center syncscreen" role="status">
      <div className="hero" aria-hidden>
        {icon}
      </div>
      <h1>{title}</h1>
      {lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
      <div className="stack">
        {onTakeOut && outcome.status === 'done' ? (
          // Loaded: taking the card out is what comes next.
          <>
            <button className="button button--go" onClick={onTakeOut}>
              ⏏ Take my card out
            </button>
            <button className="button button--ghost" onClick={onDone}>
              Pick more {books ? 'books' : 'music'}
            </button>
          </>
        ) : (
          <>
            <button className="button" onClick={onDone}>
              OK
            </button>
            {onTakeOut && MAY_TAKE_OUT.includes(outcome.status) && (
              <button className="button button--ghost" onClick={onTakeOut}>
                ⏏ Take my card out
              </button>
            )}
          </>
        )}
      </div>
    </main>
  );
}

/** The card came out mid-load (PLAN §4.2): wait for it, then main resumes on its own. */
export function PutCardBack({ name, onStop }: { name: string | null; onStop: () => void }) {
  return (
    <main className="panel panel--center syncscreen" role="alert">
      <div className="hero" aria-hidden>
        <CardIcon />
      </div>
      <h1>{name ? `Put ${name}'s card back in` : 'Put the card back in'}</h1>
      <p>The card came out before loading was finished.</p>
      <p className="muted">Put it back and loading will keep going by itself.</p>
      <button className="button button--ghost" onClick={onStop}>
        Stop loading
      </button>
    </main>
  );
}
