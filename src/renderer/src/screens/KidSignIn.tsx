import { useState, type FormEvent } from 'react';
import type { AccountWarning, ProfileView, SignInKidInput, SourceView } from '@shared/ipc';
import { api, isAppError, parentMessage, unwrap } from '../api';
import { PasswordFields, WARNING_TEXT } from './AddKid';

/** A new sign-in for a Jellyfin or Plex kid, keeping the kid, their cards and their settings. */
export function KidSignIn({
  kid,
  sources,
  onChanged,
}: {
  kid: ProfileView;
  sources: SourceView[];
  onChanged: () => void;
}) {
  const source = sources.find((s) => s.id === kid.sourceId);
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState({ userName: '', password: '' });
  const [pin, setPin] = useState('');
  /** Null while Plex is being asked. */
  const [needsPin, setNeedsPin] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<AccountWarning[]>([]);
  if (source?.kind !== 'jellyfin' && source?.kind !== 'plex') return null;
  const { kind } = source;

  const start = () => {
    setOpen(true);
    setError(null);
    setWarnings([]);
    setPin('');
    setLogin({ userName: kid.accountName ?? '', password: '' });
    if (kind !== 'plex') return;
    setNeedsPin(null);
    void api.accountChoices(source.id).then((r) => {
      // Someone renamed in Plex isn't found by name: offer the PIN box, in case.
      if (r.ok)
        setNeedsPin(r.value.plexUsers.find((u) => u.name === kid.accountName)?.needsPin ?? true);
      else
        setError(
          parentMessage(
            r.error.code === 'unauthorized' ? { ...r.error, code: 'plex-signed-out' } : r.error,
            kind,
          ),
        );
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input: SignInKidInput =
      kind === 'jellyfin' ? { kind, ...login } : { kind, pin: pin || undefined };
    setBusy(true);
    setError(null);
    try {
      setWarnings((await unwrap(api.signInKid(kid.id, input))).warnings);
      setOpen(false);
      onChanged();
    } catch (err) {
      if (isAppError(err) && err.code === 'wrong-account')
        setError(
          `That's a different account. Sign in as ${kid.accountName}, or remove this kid and add them again.`,
        );
      else setError(isAppError(err) ? parentMessage(err, kind) : String(err));
    } finally {
      setBusy(false);
    }
  };

  const button = (
    <button className="button button--ghost button--small" onClick={start}>
      Sign in again
    </button>
  );
  // Closed, it stays on the kid's own line.
  if (!open && !warnings.length) return button;
  return (
    <div className="kidbooks">
      {!open && <div className="row">{button}</div>}
      {open && (
        <form
          className="form"
          onSubmit={(e) => void submit(e)}
          aria-label={`Sign in ${kid.name} again`}
        >
          {kind === 'jellyfin' ? (
            <PasswordFields
              source={source}
              kind={kind}
              initialUserName={kid.accountName}
              onChange={(a) =>
                setLogin(
                  a?.kind === 'jellyfin'
                    ? { userName: a.userName, password: a.password }
                    : { userName: '', password: '' },
                )
              }
            />
          ) : (
            needsPin && (
              <label>
                {kid.accountName}'s Plex PIN
                <input
                  name="plex-pin"
                  inputMode="numeric"
                  pattern="[0-9]{4}"
                  title="4 numbers"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  autoComplete="off"
                />
              </label>
            )
          )}
          <div className="row">
            <button
              type="button"
              className="button button--ghost"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
            >
              Cancel
            </button>
            <button className="button" disabled={busy || (kind === 'plex' && needsPin === null)}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {warnings.map((w) => (
        <p key={w.code} className="warning">
          {WARNING_TEXT[w.code]}
        </p>
      ))}
    </div>
  );
}
