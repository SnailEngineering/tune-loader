import { useState, type FormEvent } from 'react';
import type { AccountWarning } from '@shared/ipc';
import { AVATARS, COLORS, api, isAppError, parentMessage, unwrap } from '../api';

const WARNING_TEXT: Record<AccountWarning['code'], string> = {
  'is-admin':
    'This is an administrator account. Kids should use their own restricted Jellyfin account.',
  'no-download':
    'This account is not allowed to download. Turn on "Allow media downloading" for it in Jellyfin.',
  'no-transcode':
    'This account is not allowed to convert audio. Turn on "Allow audio playback that requires transcoding" in Jellyfin.',
};

export function AddKid({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState('fox');
  const [color, setColor] = useState(COLORS[0]!);
  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<AccountWarning[]>([]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await unwrap(
        api.addKid({ name, avatar, color, jellyfinUserName: userName, password }),
      );
      if (r.warnings.length) setWarnings(r.warnings);
      else onDone();
    } catch (err) {
      setError(isAppError(err) ? parentMessage(err) : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (warnings.length) {
    return (
      <main className="panel">
        <h1>Kid added, but check this</h1>
        <ul>
          {warnings.map((w) => (
            <li key={w.code} className="warning">
              {WARNING_TEXT[w.code]}
            </li>
          ))}
        </ul>
        <button className="button" onClick={onDone}>
          OK
        </button>
      </main>
    );
  }

  return (
    <main className="panel">
      <h1>Add a kid</h1>
      <p className="muted">
        For grown-ups: each kid signs in with their own Jellyfin account. Jellyfin decides what they
        can see.
      </p>
      <form onSubmit={submit} className="form">
        <label>
          Kid's name
          <input
            name="kid-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            required
            autoFocus
          />
        </label>
        <fieldset>
          <legend>Picture</legend>
          <div className="choices">
            {Object.entries(AVATARS).map(([key, emoji]) => (
              <button
                type="button"
                key={key}
                className={`choice ${avatar === key ? 'choice--on' : ''}`}
                aria-pressed={avatar === key}
                aria-label={key}
                onClick={() => setAvatar(key)}
              >
                {emoji}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Color</legend>
          <div className="choices">
            {COLORS.map((c) => (
              <button
                type="button"
                key={c}
                className={`choice choice--color ${color === c ? 'choice--on' : ''}`}
                style={{ background: c }}
                aria-pressed={color === c}
                aria-label={`color ${c}`}
                onClick={() => setColor(c)}
              />
            ))}
          </div>
        </fieldset>
        <label>
          Their Jellyfin username
          <input
            name="jellyfin-user"
            value={userName}
            onChange={(e) => setUserName(e.target.value)}
            autoComplete="off"
            required
          />
        </label>
        <label>
          Their Jellyfin password
          <input
            name="jellyfin-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="off"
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
            {busy ? 'Signing in…' : 'Add kid'}
          </button>
        </div>
      </form>
    </main>
  );
}
