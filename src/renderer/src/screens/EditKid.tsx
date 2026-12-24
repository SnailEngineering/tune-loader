import { useEffect, useState, type FormEvent } from 'react';
import type { NewKidInput, ProfileView, SourceView } from '@shared/ipc';
import { api, isAppError, parentMessage, unwrap } from '../api';
import { FolderFields, KidLook } from './AddKid';

/** Change a kid's name, picture, color and, on a music folder, what they can see. */
export function EditKid({
  kid,
  sources,
  onSaved,
  onCancel,
}: {
  kid: ProfileView;
  sources: SourceView[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const source = sources.find((s) => s.id === kid.sourceId && s.kind === 'folder');
  const [look, setLook] = useState({ name: kid.name, avatar: kid.avatar, color: kid.color });
  const [choices, setChoices] = useState<string[] | null>(null);
  /** Null while nothing is ticked: that must not silently mean "everything". */
  const [folders, setFolders] = useState<string[] | null>(kid.folders ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!source) return;
    let live = true;
    void api.accountChoices(source.id).then((r) => {
      if (!live) return;
      // One they have that has gone from the folder stays listed, and ticked.
      if (r.ok) setChoices([...new Set([...r.value.folders, ...(kid.folders ?? [])])]);
      else setError(parentMessage(r.error, 'folder'));
    });
    return () => {
      live = false;
    };
  }, [source?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- once for this kid

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (source && !folders) return setError('Tick at least one folder.');
    setBusy(true);
    setError(null);
    try {
      // Unread folders are left as they are.
      await unwrap(api.editKid(kid.id, { ...look, folders: choices ? folders! : undefined }));
      onSaved();
    } catch (err) {
      setError(isAppError(err) ? parentMessage(err, source?.kind) : String(err));
      setBusy(false);
    }
  };
  const chosen = (account: NewKidInput['account'] | null) =>
    setFolders(account?.kind === 'folder' ? account.folders : null);

  return (
    <main className="panel">
      <h1>Change {kid.name}</h1>
      <form onSubmit={(e) => void submit(e)} className="form">
        <KidLook look={look} onChange={setLook} />
        {source && choices && (
          <FolderFields source={source} folders={choices} initial={kid.folders} onChange={chosen} />
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="row">
          <button type="button" className="button button--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button className="button" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </main>
  );
}
