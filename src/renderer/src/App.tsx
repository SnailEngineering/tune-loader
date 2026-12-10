import { useCallback, useEffect, useState } from 'react';
import type { AppState } from '@shared/ipc';
import { api, unwrap } from './api';
import { AddKid } from './screens/AddKid';
import { Browse } from './screens/Browse';
import { PickKid } from './screens/PickKid';
import { ServerSetup } from './screens/ServerSetup';

type Screen = 'auto' | 'grown-ups' | 'server' | 'add-kid';

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [screen, setScreen] = useState<Screen>('auto');

  const reload = useCallback(async () => {
    setState(await api.getState());
    setScreen('auto');
  }, []);

  useEffect(() => {
    let live = true;
    void api.getState().then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);

  if (!state) return <p className="muted panel">Starting…</p>;

  if (screen === 'server' || !state.server) {
    return (
      <ServerSetup
        initialUrl={state.server?.url}
        onDone={reload}
        onCancel={state.server ? () => setScreen('grown-ups') : undefined}
      />
    );
  }
  if (screen === 'add-kid' || state.profiles.length === 0) {
    return (
      <AddKid
        onDone={reload}
        onCancel={state.profiles.length ? () => setScreen('grown-ups') : undefined}
      />
    );
  }
  if (screen === 'grown-ups') {
    return (
      <main className="panel">
        <h1>Grown-ups</h1>
        <p>
          Server: <strong>{state.server.name}</strong> (Jellyfin {state.server.version}) at{' '}
          {state.server.url}
        </p>
        <div className="row">
          <button className="button" onClick={() => setScreen('add-kid')}>
            Add a kid
          </button>
          <button className="button button--ghost" onClick={() => setScreen('server')}>
            Change server
          </button>
          <button className="button button--ghost" onClick={() => setScreen('auto')}>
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
                  await reload();
                  setScreen('grown-ups');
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

  const active = state.profiles.find((p) => p.id === state.activeProfileId);
  if (!active) {
    return (
      <PickKid
        profiles={state.profiles}
        onGrownUps={() => setScreen('grown-ups')}
        onPick={async (id) => {
          await unwrap(api.setActiveProfile(id));
          await reload();
        }}
      />
    );
  }
  return (
    <Browse profile={active} onSwitchKid={() => setState({ ...state, activeProfileId: null })} />
  );
}
