import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { ConnectSourceInput, ErrorCode, PlexSignInStatus, SourceView } from '@shared/ipc';
import { httpInstead } from '../address';
import { SOURCE_NAMES, api, isAppError, parentMessage, unwrap } from '../api';

type Kind = SourceView['kind'];

const KINDS: { kind: Kind; icon: string; text: string }[] = [
  { kind: 'jellyfin', icon: '🪼', text: 'A Jellyfin server at home' },
  { kind: 'plex', icon: '▶️', text: 'A Plex server and your Plex Home' },
  { kind: 'folder', icon: '📁', text: 'A folder on this computer, a drive or a network share' },
  { kind: 'audiobookshelf', icon: '📚', text: 'Audiobooks from an Audiobookshelf server' },
];

const why = (err: unknown, kind: Kind) =>
  isAppError(err) ? parentMessage(err, kind) : String(err);

/** Add a music source, or change where an existing one is (docs/SOURCES.md). */
export function SourceSetup({
  first,
  lost,
  source,
  onDone,
  onCancel,
}: {
  /** Nothing is set up yet. */
  first: boolean;
  /** There was something, but it couldn't be read. */
  lost?: boolean;
  /** The source to change; absent to add one. */
  source?: SourceView;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [kind, setKind] = useState<Kind | null>(source?.kind ?? null);
  const back = source ? onCancel : () => setKind(null);

  if (kind === 'jellyfin' || kind === 'audiobookshelf')
    return <Server kind={kind} source={source} onDone={onDone} onBack={back} />;
  if (kind === 'plex') return <Plex onDone={onDone} onBack={back} />;
  if (kind === 'folder') return <Folder source={source} onDone={onDone} onBack={back} />;
  return (
    <main className="panel">
      <h1>{first ? 'Set up Tune Loader' : 'Add music or audiobooks'}</h1>
      {first && lost && (
        <p className="warning" role="alert">
          Tune Loader couldn't read its old settings, so it has to be set up again. Your cards and
          music are fine. To get the old settings back, see “If your settings are gone” in the
          install guide first.
        </p>
      )}
      <p className="muted">For grown-ups: where is your music?</p>
      <div className="sources">
        {KINDS.map((k) => (
          <button key={k.kind} className="source" onClick={() => setKind(k.kind)}>
            <span className="source__icon" aria-hidden>
              {k.icon}
            </span>
            <span>
              <strong>{SOURCE_NAMES[k.kind]}</strong>
              <span className="muted">{k.text}</span>
            </span>
          </button>
        ))}
      </div>
      {onCancel && (
        <button className="button button--ghost" onClick={onCancel}>
          Cancel
        </button>
      )}
    </main>
  );
}

/** Shared by the forms: connect, show what went wrong, or finish. */
function useConnect(kind: Kind, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<ErrorCode | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setCode(null);
    try {
      await work();
    } catch (err) {
      setError(why(err, kind));
      if (isAppError(err)) setCode(err.code);
    } finally {
      setBusy(false);
    }
  };
  const connect = (input: ConnectSourceInput) =>
    run(async () => {
      await unwrap(api.connectSource(input));
      onDone();
    });
  return { busy, error, code, setError, run, connect };
}

function ErrorText({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="error">
      {children}
    </p>
  ) : null;
}

type FormProps = { source?: SourceView; onDone: () => void; onBack?: () => void };

function Server({
  kind,
  source,
  onDone,
  onBack,
}: FormProps & { kind: 'jellyfin' | 'audiobookshelf' }) {
  const name = SOURCE_NAMES[kind];
  const [url, setUrl] = useState(source?.location ?? '');
  /** The address the last try was for: what it said is only about that one. */
  const [tried, setTried] = useState('');
  const { busy, error, code, connect } = useConnect(kind, onDone);
  const send = (address: string) => {
    setTried(address);
    void connect(
      kind === 'jellyfin' ? { kind, url: address } : { kind, url: address, sourceId: source?.id },
    );
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(url);
  };
  const http = url === tried ? httpInstead(url, code) : null;
  return (
    <main className="panel">
      <h1>{name}</h1>
      <p className="muted">Enter your {name} server's address, the one you use in your browser.</p>
      <form onSubmit={submit} className="form">
        <label>
          {name} address
          <input
            name="server-url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={`https://${kind}.home.example`}
            autoFocus
            required
          />
        </label>
        <ErrorText>{error}</ErrorText>
        {http && (
          <div className="row">
            <button
              type="button"
              className="button button--ghost"
              onClick={() => {
                setUrl(http);
                send(http);
              }}
            >
              Try http:// instead
            </button>
            <span className="muted">
              http:// isn't encrypted: others on your network could see passwords. Fine for most
              home networks.
            </span>
          </div>
        )}
        <div className="row">
          {onBack && (
            <button type="button" className="button button--ghost" onClick={onBack}>
              Back
            </button>
          )}
          <button className="button" disabled={busy}>
            {busy ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      </form>
    </main>
  );
}

function Folder({ source, onDone, onBack }: FormProps) {
  const [path, setPath] = useState(source?.location ?? '');
  const { busy, error, run, connect } = useConnect('folder', onDone);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void connect({ kind: 'folder', path, sourceId: source?.id });
  };
  return (
    <main className="panel">
      <h1>Music folder</h1>
      <p className="muted">
        Pick the folder your music is in. It can be on this computer, a USB drive, or a network
        share you have connected. Tune Loader only reads it and never changes your files.
      </p>
      <form onSubmit={submit} className="form">
        <label>
          Folder
          <input
            name="folder-path"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="/Volumes/Music"
            autoFocus
            required
          />
        </label>
        <div>
          <button
            type="button"
            className="button button--ghost"
            onClick={() =>
              void run(async () => {
                const picked = await unwrap(api.pickFolder());
                if (picked) setPath(picked);
              })
            }
          >
            Choose folder…
          </button>
        </div>
        <ErrorText>{error}</ErrorText>
        <div className="row">
          {onBack && (
            <button type="button" className="button button--ghost" onClick={onBack}>
              Back
            </button>
          )}
          <button className="button" disabled={busy}>
            {busy ? 'Checking…' : 'Use this folder'}
          </button>
        </div>
      </form>
    </main>
  );
}

const POLL_MS = 2000;

function Plex({ onDone, onBack }: FormProps) {
  const [status, setStatus] = useState<PlexSignInStatus | null>(null);
  const { busy, error, setError, run, connect } = useConnect('plex', onDone);
  const waiting = status?.status === 'waiting';

  // Poll while the grown-up signs in in their browser.
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const r = await api.pollPlexSignIn();
      if (!live) return;
      if (r.ok) setStatus(r.value);
      else if (!['unreachable', 'timeout', 'server-error'].includes(r.error.code)) {
        setError(why(r.error, 'plex'));
        setStatus(null);
        return;
      }
      timer = setTimeout(() => void poll(), POLL_MS);
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [waiting, setError]);

  // Already signed in (adding a second server)? Then go straight to the list.
  useEffect(() => {
    let live = true;
    void api.pollPlexSignIn().then((r) => {
      if (live && r.ok && r.value.status === 'ready') setStatus(r.value);
    });
    return () => {
      live = false;
    };
  }, []);

  const signIn = () =>
    run(async () => {
      await unwrap(api.startPlexSignIn());
      setStatus({ status: 'waiting' });
    });

  return (
    <main className="panel">
      <h1>Plex</h1>
      {status?.status === 'ready' ? (
        <>
          <p>Which server has your music?</p>
          {status.servers.length === 0 && (
            <p className="warning">There are no Plex servers on this account.</p>
          )}
          <div className="sources">
            {status.servers.map((s) => (
              <button
                key={s.id}
                className="source"
                disabled={busy}
                onClick={() => void connect({ kind: 'plex', serverId: s.id })}
              >
                <strong>{s.name}</strong>
              </button>
            ))}
          </div>
          {busy && <p className="muted">Connecting…</p>}
        </>
      ) : waiting ? (
        <p role="status">
          Finish signing in to Plex in your browser. This page carries on by itself.
        </p>
      ) : (
        <p className="muted">
          Sign in with the Plex account that owns the server. Your browser opens for this, and Tune
          Loader never sees your password.
        </p>
      )}
      {status?.status === 'expired' && !error && (
        <p className="warning">That took too long. Please sign in again.</p>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="row">
        {onBack && (
          <button className="button button--ghost" onClick={onBack}>
            Back
          </button>
        )}
        <button
          className={`button ${status?.status === 'ready' ? 'button--ghost' : ''}`}
          disabled={busy}
          onClick={() => void signIn()}
        >
          {waiting
            ? 'Open the sign-in page again'
            : status?.status === 'ready'
              ? 'Use another Plex account'
              : 'Sign in to Plex'}
        </button>
      </div>
    </main>
  );
}
