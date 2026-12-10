import type { ProfileView } from '@shared/ipc';
import { AVATARS } from '../api';

/** Temporary: until card detection (Phase 2) picks the kid from the inserted card. */
export function PickKid({
  profiles,
  onPick,
  onGrownUps,
}: {
  profiles: ProfileView[];
  onPick: (id: string) => void;
  onGrownUps: () => void;
}) {
  return (
    <main className="panel panel--center">
      <h1>Who's loading music?</h1>
      <div className="kids">
        {profiles.map((p) => (
          <button
            key={p.id}
            className="kid"
            style={{ borderColor: p.color }}
            onClick={() => onPick(p.id)}
            disabled={!p.signedIn}
          >
            <span className="kid__avatar">{AVATARS[p.avatar] ?? '🙂'}</span>
            <span className="kid__name">{p.name}</span>
            {!p.signedIn && <span className="muted">Needs a grown-up</span>}
          </button>
        ))}
      </div>
      <button className="link" onClick={onGrownUps}>
        Grown-ups
      </button>
    </main>
  );
}
