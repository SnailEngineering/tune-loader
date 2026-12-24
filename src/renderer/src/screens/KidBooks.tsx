import { useState, type FormEvent } from 'react';
import type { AccountWarning, NewKidInput, ProfileView, SourceView } from '@shared/ipc';
import { api, isAppError, parentMessage, unwrap } from '../api';
import { Confirm } from '../components/Confirm';
import { PasswordFields, WARNING_TEXT } from './AddKid';

/** One kid's audiobooks: add them to their music, sign in again, or take them away. */
export function KidBooks({
  kid,
  sources,
  onChanged,
}: {
  kid: ProfileView;
  sources: SourceView[];
  onChanged: () => void;
}) {
  const shelves = sources.filter((s) => s.kind === 'audiobookshelf');
  const main = shelves.find((s) => s.id === kid.sourceId);
  const [open, setOpen] = useState(false);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [account, setAccount] = useState<NewKidInput['account'] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<AccountWarning[]>([]);

  const current = main ? { signedIn: kid.signedIn, accountName: kid.accountName } : kid.books;
  const source =
    main ??
    shelves.find((s) => s.id === (sourceId ?? kid.books?.sourceId ?? shelves[0]?.id)) ??
    shelves[0];
  if (!source) return null;

  const save = async (input: Parameters<typeof api.setKidBooks>[1]) => {
    setBusy(true);
    setError(null);
    try {
      setWarnings((await unwrap(api.setKidBooks(kid.id, input))).warnings);
      setOpen(false);
      onChanged();
    } catch (err) {
      setError(isAppError(err) ? parentMessage(err, 'audiobookshelf') : String(err));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (account?.kind === 'audiobookshelf')
      void save({
        sourceId: account.sourceId,
        userName: account.userName,
        password: account.password,
      });
  };

  return (
    <div className="kidbooks">
      {!open && (
        <div className="row">
          {current && !main && (
            <span className="muted">
              📚 {current.accountName}
              {current.signedIn ? '' : ' (not signed in)'}
            </span>
          )}
          <button className="button button--ghost button--small" onClick={() => setOpen(true)}>
            {current ? 'Audiobooks: sign in again' : '📚 Add audiobooks'}
          </button>
          {kid.books && !main && (
            <Confirm
              label="Remove audiobooks"
              question={`Take away ${kid.name}'s audiobooks? Books already on cards stay there.`}
              yes="Yes, remove"
              no="No, keep"
              onYes={() => save(null)}
            />
          )}
        </div>
      )}
      {open && (
        <form className="form" onSubmit={submit} aria-label={`Audiobooks for ${kid.name}`}>
          {shelves.length > 1 && !main && (
            <label>
              Audiobooks from
              <select
                value={source.id}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  setAccount(null);
                }}
              >
                {shelves.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.location}
                  </option>
                ))}
              </select>
            </label>
          )}
          <PasswordFields
            key={source.id}
            source={source}
            kind="audiobookshelf"
            onChange={setAccount}
          />
          <div className="row">
            <button type="button" className="button button--ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button className="button" disabled={busy}>
              {busy ? 'Checking…' : 'Sign in'}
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
