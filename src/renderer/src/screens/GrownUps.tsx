import { useEffect, useState } from 'react';
import type { AppState, CardView, ParentStatusView, SourceView, UpdateView } from '@shared/ipc';
import { SOURCE_NAMES, api, isAppError, parentMessage, unwrap } from '../api';
import { Confirm } from '../components/Confirm';
import { CardTools } from './CardTools';
import { EditKid } from './EditKid';
import { Help } from './Help';
import { KidBooks } from './KidBooks';
import { KidSignIn } from './KidSignIn';
import { PinSettings } from './PinPad';

const THEMES = [
  ['system', '💻 Same as this computer'],
  ['light', '☀️ Light'],
  ['dark', '🌙 Dark'],
] as const;

export function GrownUps({
  state,
  cards,
  onChanged,
  onAddKid,
  onSource,
  onDone,
}: {
  state: AppState;
  cards: CardView[];
  onChanged: () => void;
  onAddKid: () => void;
  onSource: (source?: SourceView) => void;
  onDone: () => void;
}) {
  const [parent, setParent] = useState<ParentStatusView | null>(null);
  const refreshParent = () => void api.parentStatus().then(setParent);
  useEffect(refreshParent, []);
  const [update, setUpdate] = useState<UpdateView | null>(null);
  useEffect(() => void api.updateStatus().then(setUpdate), []);
  const [error, setError] = useState<string | null>(null);
  const [kidError, setKidError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const describe = (p: AppState['profiles'][number]) => {
    const source = state.sources.find((s) => s.id === p.sourceId);
    if (!source) return 'not signed in';
    const trouble = p.expired ? ' needs to sign in again' : p.signedIn ? '' : ' (not signed in)';
    return `${source.name}: ${p.accountName ?? 'all the music'}${trouble}`;
  };
  const kid = state.profiles.find((p) => p.id === editing);
  if (kid)
    return (
      <EditKid
        kid={kid}
        sources={state.sources}
        onSaved={() => {
          setEditing(null);
          onChanged();
        }}
        onCancel={() => setEditing(null)}
      />
    );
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
      <div className="row">
        <button className="button" onClick={onAddKid}>
          Add a kid
        </button>
        <button
          className="button button--ghost"
          onClick={() => void api.lockParent().then(onDone, onDone)}
        >
          Done
        </button>
      </div>
      <section className="section">
        <h2>Kids</h2>
        <ul className="plainlist">
          {state.profiles.map((p) => (
            <li key={p.id} className="row">
              <span>
                {p.name} <span className="muted">{describe(p)}</span>
              </span>
              <button
                className="button button--ghost button--small"
                onClick={() => setEditing(p.id)}
              >
                Change
              </button>
              <Confirm
                label="Remove"
                question={`Remove ${p.name}? The music on ${p.name}'s cards stays. To change those cards again, add ${p.name} back with the same account.`}
                yes="Yes, remove"
                no="No, keep"
                onYes={() => {
                  setKidError(null);
                  return unwrap(api.removeKid(p.id)).then(onChanged, (err) =>
                    setKidError(isAppError(err) ? parentMessage(err) : String(err)),
                  );
                }}
              />
              <KidSignIn kid={p} sources={state.sources} onChanged={onChanged} />
              <KidBooks kid={p} sources={state.sources} onChanged={onChanged} />
            </li>
          ))}
        </ul>
        {kidError && (
          <p role="alert" className="error">
            {kidError}
          </p>
        )}
      </section>
      <section className="section">
        <h2>Music and audiobooks</h2>
        <ul className="plainlist">
          {state.sources.map((s) => (
            <li key={s.id} className="row">
              <span>
                <strong>{s.name}</strong>{' '}
                <span className="muted">
                  {SOURCE_NAMES[s.kind]} {s.version} · {s.location}
                </span>
              </span>
              <button className="button button--ghost" onClick={() => onSource(s)}>
                Change
              </button>
              <Confirm
                label="Remove"
                question={`Remove ${s.name}? Songs from it stay on the cards.`}
                yes="Yes, remove"
                no="No, keep"
                onYes={() => {
                  setError(null);
                  return unwrap(api.removeSource(s.id)).then(onChanged, (err) =>
                    setError(isAppError(err) ? parentMessage(err, s.kind) : String(err)),
                  );
                }}
              />
            </li>
          ))}
        </ul>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="button button--ghost" onClick={() => onSource()}>
          Add music or audiobooks
        </button>
      </section>
      <CardTools cards={cards} profiles={state.profiles} />
      <Help lastLoad={state.lastLoad} />
      <section className="section">
        <h2>Light or dark</h2>
        <div className="row" role="group" aria-label="Light or dark">
          {THEMES.map(([theme, label]) => (
            <button
              key={theme}
              className={`tab ${state.theme === theme ? 'tab--on' : ''}`}
              aria-pressed={state.theme === theme}
              onClick={() => void unwrap(api.setTheme(theme)).then(onChanged)}
            >
              {label}
            </button>
          ))}
        </div>
      </section>
      <section className="section">
        <h2>Grown-ups PIN</h2>
        {parent && <PinSettings pinSet={parent.pinSet} onChanged={refreshParent} />}
      </section>
    </main>
  );
}
