import { useEffect, useState, type FormEvent } from 'react';
import type {
  AccountChoices,
  AccountWarning,
  NewKidInput,
  ProfileView,
  SourceView,
} from '@shared/ipc';
import { firstUnused } from '../cardChoice';
import { AVATARS, COLORS, SOURCE_NAMES, api, isAppError, parentMessage, unwrap } from '../api';

export const WARNING_TEXT: Record<AccountWarning['code'], string> = {
  'is-admin': 'This is an administrator account. Kids should use their own restricted one.',
  'no-download':
    'This account is not allowed to download, so cards can\'t be loaded. In Jellyfin, turn on "Allow media downloading" for it. In Plex, turn on "Allow Downloads". In Audiobookshelf, turn on "Can Download".',
  'no-transcode':
    'This account is not allowed to convert audio. Turn on "Allow audio playback that requires transcoding" in Jellyfin.',
  'no-converter':
    "This computer has no ffmpeg. MP3s will load, but FLAC and other songs can't be converted until you install it.",
  'shared-account':
    'Another kid here is the same person in Plex. That works, but they share their playlists.',
};

type Look = { name: string; avatar: string; color: string };

/** A kid's name, picture and color: the same fields when adding one and when changing one. */
export function KidLook({ look, onChange }: { look: Look; onChange: (look: Look) => void }) {
  return (
    <>
      <label>
        Kid's name
        <input
          name="kid-name"
          value={look.name}
          onChange={(e) => onChange({ ...look, name: e.target.value })}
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
              className={`choice ${look.avatar === key ? 'choice--on' : ''}`}
              aria-pressed={look.avatar === key}
              aria-label={key}
              onClick={() => onChange({ ...look, avatar: key })}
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
              className={`choice choice--color ${look.color === c ? 'choice--on' : ''}`}
              style={{ background: c }}
              aria-pressed={look.color === c}
              aria-label={`color ${c}`}
              onClick={() => onChange({ ...look, color: c })}
            />
          ))}
        </div>
      </fieldset>
    </>
  );
}

export function AddKid({
  sources,
  kids,
  onDone,
  onCancel,
  onOtherSource,
}: {
  sources: SourceView[];
  /** The kids there are, so a new one gets a picture and color of their own. */
  kids: ProfileView[];
  onDone: () => void;
  onCancel?: () => void;
  /** Set up music from somewhere else first. */
  onOtherSource?: () => void;
}) {
  // Audiobooks can be added to any kid later, so offer music first.
  const first = sources.find((s) => s.kind !== 'audiobookshelf') ?? sources[0]!;
  const [sourceId, setSourceId] = useState(first.id);
  const source = sources.find((s) => s.id === sourceId) ?? first;
  const [account, setAccount] = useState<NewKidInput['account'] | null>(null);
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState(() =>
    firstUnused(
      Object.keys(AVATARS),
      kids.map((k) => k.avatar),
    ),
  );
  const [color, setColor] = useState(() =>
    firstUnused(
      COLORS,
      kids.map((k) => k.color),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<AccountWarning[]>([]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!account) {
      setError('Pick who this kid is.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await unwrap(api.addKid({ name, avatar, color, account }));
      if (r.warnings.length) setWarnings(r.warnings);
      else onDone();
    } catch (err) {
      setError(isAppError(err) ? parentMessage(err, source.kind) : String(err));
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
      <form onSubmit={submit} className="form">
        <KidLook
          look={{ name, avatar, color }}
          onChange={(look) => {
            setName(look.name);
            setAvatar(look.avatar);
            setColor(look.color);
          }}
        />
        {sources.length > 1 && (
          <label>
            Music from
            <select
              name="source"
              value={source.id}
              onChange={(e) => {
                setSourceId(e.target.value);
                setAccount(null);
              }}
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({SOURCE_NAMES[s.kind]})
                </option>
              ))}
            </select>
          </label>
        )}
        <AccountFields key={source.id} source={source} onChange={setAccount} />
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="row">
          {onCancel && (
            <button
              type="button"
              className="button button--ghost"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </button>
          )}
          {onOtherSource && (
            <button
              type="button"
              className="button button--ghost"
              disabled={busy}
              onClick={onOtherSource}
            >
              Use other music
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

type FieldsProps = {
  source: SourceView;
  onChange: (account: NewKidInput['account'] | null) => void;
};

function AccountFields(props: FieldsProps) {
  switch (props.source.kind) {
    case 'jellyfin':
    case 'audiobookshelf':
      return <PasswordFields {...props} kind={props.source.kind} />;
    case 'plex':
    case 'folder':
      return <ChoiceFields {...props} />;
  }
}

/** A user name and password on the source's own server. */
export function PasswordFields({
  source,
  kind,
  onChange,
  initialUserName = '',
}: FieldsProps & { kind: 'jellyfin' | 'audiobookshelf'; initialUserName?: string }) {
  const server = SOURCE_NAMES[kind];
  const [userName, setUserName] = useState(initialUserName);
  const [password, setPassword] = useState('');
  const update = (u: string, p: string) => {
    setUserName(u);
    setPassword(p);
    onChange(u ? { kind, sourceId: source.id, userName: u, password: p } : null);
  };
  return (
    <>
      <p className="muted">
        Each kid signs in with their own {server} account. {server} decides what they can see.
      </p>
      <label>
        Their {server} username
        <input
          name={`${kind}-user`}
          value={userName}
          onChange={(e) => update(e.target.value, password)}
          autoComplete="off"
          required
        />
      </label>
      <label>
        Their {server} password
        <input
          name={`${kind}-password`}
          type="password"
          value={password}
          onChange={(e) => update(userName, e.target.value)}
          autoComplete="off"
        />
      </label>
    </>
  );
}

/** Plex Home users and folders both have to be looked up first. */
function ChoiceFields({ source, onChange }: FieldsProps) {
  const [choices, setChoices] = useState<AccountChoices | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void api.accountChoices(source.id).then((r) => {
      if (!live) return;
      if (!r.ok) setError(parentMessage(r.error, source.kind));
      else {
        setChoices(r.value);
        if (source.kind === 'folder')
          onChange({ kind: 'folder', sourceId: source.id, folders: [] });
      }
    });
    return () => {
      live = false;
    };
  }, [source.id, source.kind, onChange]);
  if (error)
    return (
      <p role="alert" className="error">
        {error}
      </p>
    );
  if (!choices) return <p className="muted">Looking…</p>;
  return source.kind === 'plex' ? (
    <PlexFields users={choices.plexUsers} source={source} onChange={onChange} />
  ) : (
    <FolderFields folders={choices.folders} source={source} onChange={onChange} />
  );
}

function PlexFields({
  users,
  source,
  onChange,
}: FieldsProps & { users: AccountChoices['plexUsers'] }) {
  const [userId, setUserId] = useState('');
  const [pin, setPin] = useState('');
  const user = users.find((u) => u.id === userId);
  const update = (id: string, p: string) => {
    setUserId(id);
    setPin(p);
    const needsPin = users.find((u) => u.id === id)?.needsPin;
    onChange(
      id ? { kind: 'plex', sourceId: source.id, userId: id, pin: needsPin ? p : undefined } : null,
    );
  };
  return (
    <>
      <fieldset>
        <legend>Who are they in Plex Home?</legend>
        <p className="muted">Plex decides what each person can see.</p>
        {users.length === 0 && (
          <p className="warning">
            This account has no Plex Home yet. Add your kids there first, in Plex's settings.
          </p>
        )}
        <div className="checks">
          {users.map((u) => (
            <label key={u.id} className="check">
              <input
                type="radio"
                name="plex-user"
                checked={userId === u.id}
                onChange={() => update(u.id, '')}
              />
              {u.name}
              {u.isAdmin && <span className="muted"> (you)</span>}
            </label>
          ))}
        </div>
      </fieldset>
      {user?.needsPin && (
        <label>
          {user.name}'s Plex PIN
          <input
            name="plex-pin"
            inputMode="numeric"
            pattern="[0-9]{4}"
            title="4 numbers"
            value={pin}
            onChange={(e) => update(userId, e.target.value)}
            autoComplete="off"
            required
          />
        </label>
      )}
    </>
  );
}

export function FolderFields({
  folders,
  source,
  onChange,
  initial = [],
}: FieldsProps & { folders: string[]; initial?: string[] }) {
  const [all, setAll] = useState(!initial.length);
  const [picked, setPicked] = useState(initial);
  const update = (everything: boolean, list: string[]) => {
    setAll(everything);
    setPicked(list);
    // Nothing ticked must not silently mean "everything".
    onChange(
      everything || list.length
        ? { kind: 'folder', sourceId: source.id, folders: everything ? [] : list }
        : null,
    );
  };
  return (
    <fieldset>
      <legend>What can they see?</legend>
      <div className="checks">
        <label className="check">
          <input type="radio" name="see" checked={all} onChange={() => update(true, picked)} />
          All the music
        </label>
        <label className="check">
          <input
            type="radio"
            name="see"
            checked={!all}
            disabled={!folders.length}
            onChange={() => update(false, picked)}
          />
          Only some folders
        </label>
      </div>
      {!all && (
        <div className="checks checks--list">
          {folders.map((f) => (
            <label key={f} className="check">
              <input
                type="checkbox"
                checked={picked.includes(f)}
                onChange={(e) =>
                  update(false, e.target.checked ? [...picked, f] : picked.filter((x) => x !== f))
                }
              />
              {f}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
