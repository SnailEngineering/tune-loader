import { useState } from 'react';
import type { CardView, EjectResult, ProfileView } from '@shared/ipc';
import { AVATARS, kidMessage } from '../api';
import { ownerOf } from '../cardChoice';
import { CardIcon } from '../components/icons';
import { Modal } from '../components/Modal';
import { size } from '../words';

/**
 * Everything that is in, to take out together: a player shows its own storage and its card, and
 * both have to go before the cable does.
 */
export function TakeOutCards({
  cards,
  profiles,
  onEject,
  onClose,
}: {
  cards: CardView[];
  profiles: ProfileView[];
  /** What each one said; it closes the box itself once all of them are out. */
  onEject: (cards: CardView[]) => Promise<EjectResult[]>;
  onClose: () => void;
}) {
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const picked = cards.filter((c) => !left.has(c.volumeId));
  return (
    <Modal label="What are you taking out?" onClose={() => !busy && onClose()}>
      <h2>What are you taking out?</h2>
      <p className="muted">Unplugging a music player? Take out everything that's on it.</p>
      <ul className="takeout">
        {cards.map((c) => {
          const owner = ownerOf(c, profiles);
          return (
            <li key={c.volumeId}>
              <label className="takeout__card">
                <input
                  type="checkbox"
                  checked={!left.has(c.volumeId)}
                  disabled={busy}
                  onChange={(e) => {
                    const next = new Set(left);
                    if (e.target.checked) next.delete(c.volumeId);
                    else next.add(c.volumeId);
                    setLeft(next);
                  }}
                />
                <span aria-hidden>{owner ? (AVATARS[owner.avatar] ?? '🙂') : <CardIcon />}</span>
                <span>
                  <strong>{owner ? `${owner.name}'s card` : c.label || 'A card'}</strong>{' '}
                  <span className="muted">
                    {owner && c.label ? `${c.label} · ` : ''}
                    {size(c.sizeBytes)}
                  </span>
                </span>
              </label>
              {errors[c.volumeId] && (
                <p className="error" role="alert">
                  {errors[c.volumeId]}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <div className="stack">
        <button
          className="button button--go"
          autoFocus
          disabled={busy || !picked.length}
          onClick={async () => {
            setBusy(true);
            setErrors({});
            const results = await onEject(picked);
            setErrors(
              Object.fromEntries(
                results.flatMap((r) => (r.error ? [[r.volumeId, kidMessage(r.error)]] : [])),
              ),
            );
            setBusy(false);
          }}
        >
          {busy ? 'Taking out…' : `⏏ Take out${picked.length > 1 ? ` ${picked.length}` : ''}`}
        </button>
        <button className="button button--ghost" disabled={busy} onClick={onClose}>
          Go back
        </button>
      </div>
    </Modal>
  );
}
