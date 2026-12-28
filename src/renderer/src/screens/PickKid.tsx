import type { ProfileView } from '@shared/ipc';
import { AVATARS } from '../api';
import { GrownUpsButton } from '../components/GrownUpsButton';

/** Temporary: until card detection (Phase 2) picks the kid from the inserted card. */
export function PickKid({
  profiles,
  onPick,
  onGrownUps,
  onBack,
}: {
  profiles: ProfileView[];
  onPick: (id: string) => void;
  onGrownUps: () => void;
  onBack: () => void;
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
      <div className="row row--center">
        <button className="button button--ghost" onClick={onBack}>
          Back
        </button>
      </div>
      <GrownUpsButton onClick={onGrownUps} />
    </main>
  );
}
