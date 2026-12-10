import { useState, type FormEvent } from 'react';
import { api, isAppError, parentMessage, unwrap } from '../api';

export function ServerSetup({
  initialUrl,
  onDone,
  onCancel,
}: {
  initialUrl?: string;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [url, setUrl] = useState(initialUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unwrap(api.connectServer(url));
      onDone();
    } catch (err) {
      setError(isAppError(err) ? parentMessage(err) : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="panel">
      <h1>Set up Tune Loader</h1>
      <p className="muted">
        For grown-ups: enter your Jellyfin server's address, the one you use in your browser.
      </p>
      <form onSubmit={submit} className="form">
        <label>
          Jellyfin address
          <input
            name="server-url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://jellyfin.home.example"
            autoFocus
            required
          />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="row">
          {onCancel && (
            <button type="button" className="button button--ghost" onClick={onCancel}>
              Cancel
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
