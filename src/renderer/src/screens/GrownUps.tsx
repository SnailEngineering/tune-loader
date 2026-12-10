import type { AppState } from '@shared/ipc';
import { api, unwrap } from '../api';

export function GrownUps({
  state,
  onChanged,
  onAddKid,
  onServer,
  onDone,
}: {
  state: AppState;
  onChanged: () => void;
  onAddKid: () => void;
  onServer: () => void;
  onDone: () => void;
}) {
  return (
    <main className="panel">
      <h1>Grown-ups</h1>
      {state.server && (
        <p>
          Server: <strong>{state.server.name}</strong> (Jellyfin {state.server.version}) at{' '}
          {state.server.url}
        </p>
      )}
      <div className="row">
        <button className="button" onClick={onAddKid}>
          Add a kid
        </button>
        <button className="button button--ghost" onClick={onServer}>
          Change server
        </button>
        <button className="button button--ghost" onClick={onDone}>
          Done
        </button>
      </div>
      <h2>Kids</h2>
      <ul className="plainlist">
        {state.profiles.map((p) => (
          <li key={p.id} className="row">
            <span>
              {p.name} (Jellyfin: {p.jellyfinUserName ?? 'not signed in'})
            </span>
            <button
              className="button button--ghost"
              onClick={async () => {
                await unwrap(api.removeKid(p.id));
                onChanged();
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}
