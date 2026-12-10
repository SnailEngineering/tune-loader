import { useEffect, useState } from 'react';
import type { AppState, ParentStatusView, UpdateView } from '@shared/ipc';
import { api, unwrap } from '../api';
import { PinSettings } from './PinPad';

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
  const [parent, setParent] = useState<ParentStatusView | null>(null);
  const refreshParent = () => void api.parentStatus().then(setParent);
  useEffect(refreshParent, []);
  const [update, setUpdate] = useState<UpdateView | null>(null);
  useEffect(() => void api.updateStatus().then(setUpdate), []);
  return (
    <main className="panel">
      <h1>Grown-ups</h1>
      {update && (
        <div className="banner row" role="status">
          <span>
            🎁 Tune Loader {update.version} is out. Download it, then install it over this one.
          </span>
          <button className="button" onClick={() => void unwrap(api.openUpdate())}>
            {update.fileName ? `Download ${update.fileName}` : 'Open the download page'}
          </button>
        </div>
      )}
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
        <button
          className="button button--ghost"
          onClick={() => void api.lockParent().then(onDone, onDone)}
        >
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
      <h2>Grown-ups PIN</h2>
      {parent && <PinSettings pinSet={parent.pinSet} onChanged={refreshParent} />}
    </main>
  );
}
