import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LibraryView, PlaylistEdit, PlaylistEditResult } from '@shared/ipc';
import type { PlaylistEntry } from '@shared/library';
import { Confirm } from '../components/Confirm';
import { PlaylistAddIcon, PlusIcon } from '../components/icons';
import { Modal } from '../components/Modal';
import { api, isAppError, kidMessage, unwrap } from '../api';
import { useCard } from '../cardContext';
import { PlayButton } from '../player';
import { count, duration } from '../words';

/**
 * The kid-friendly playlist maker (PLAN §4.2 step 5b): make a playlist, add songs from albums
 * and search, reorder with big ▲▼ buttons, take songs out, rename, undo. Edits go straight to
 * the kid's account on the server (or app data for a folder); "Load my card" then copies the playlist like an album.
 */

const NAME_IDEAS = [
  '🚗 Road Trip',
  '🌙 Bedtime',
  '💃 Dance Party',
  '⭐ My Favorites',
  '🏃 Run Around',
  '☀️ Good Morning',
];

const message = (err: unknown) => (isAppError(err) ? kidMessage(err) : String(err));

/** Edits a playlist, then re-reads the card: a playlist on it may now need loading. */
function useEdit() {
  const card = useCard();
  return async (e: PlaylistEdit): Promise<PlaylistEditResult> => {
    const result = await unwrap(api.editPlaylist(e));
    await card?.refresh();
    return result;
  };
}

/**
 * "New playlist" with name ideas; calls back with the new playlist, and whether the form is still
 * open: the kid may have gone elsewhere while it was being made.
 */
export function NewPlaylist({
  trackIds = [],
  library,
  onCreated,
  onCancel,
}: {
  trackIds?: string[];
  library: LibraryView;
  onCreated: (playlistId: string, name: string, waiting: boolean) => void;
  onCancel: () => void;
}) {
  const edit = useEdit();
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second playlist of the same name would only confuse.
  const used = new Set(library.playlists.map((p) => p.name));
  const ideas = NAME_IDEAS.filter((idea) => !used.has(idea));
  const create = async (n: string) => {
    const trimmed = n.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const r = await edit({ op: 'create', name: trimmed, trackIds });
      onCreated(r.playlistId, trimmed, open.current);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };
  return (
    <div className="newplaylist" role="dialog" aria-label="New playlist">
      <h3>Name your playlist</h3>
      {ideas.length > 0 && (
        <div className="chips">
          {ideas.map((idea) => (
            <button key={idea} className="chip" disabled={busy} onClick={() => void create(idea)}>
              {idea}
            </button>
          ))}
        </div>
      )}
      <form
        className="newplaylist__form"
        onSubmit={(e) => {
          e.preventDefault();
          void create(name);
        }}
      >
        <input
          className="search"
          value={name}
          maxLength={100}
          placeholder={ideas.length ? 'Or type a name…' : 'Type a name…'}
          aria-label="Playlist name"
          onChange={(e) => setName(e.target.value)}
        />
        <button className="button button--go" disabled={busy || !name.trim()}>
          Make it!
        </button>
        <button type="button" className="button button--ghost" onClick={onCancel}>
          Cancel
        </button>
      </form>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** "Add to a playlist": pick one of the kid's playlists, or make a new one. */
export function AddToPlaylist({
  trackIds,
  library,
  label = (
    <>
      <PlaylistAddIcon /> Add to a playlist
    </>
  ),
  ariaLabel,
  small = false,
  onChanged,
}: {
  trackIds: string[];
  library: LibraryView;
  label?: ReactNode;
  /** Accessible name when the visible label is just an icon. */
  ariaLabel?: string;
  small?: boolean;
  onChanged: () => void;
}) {
  const edit = useEdit();
  const [open, setOpen] = useState<'closed' | 'pick' | 'new'>('closed');
  const [note, setNote] = useState<string | null>(null);
  const add = async (playlistId: string, name: string) => {
    try {
      const r = await edit({ op: 'add', playlistId, trackIds });
      const n = r.added ?? 0;
      setNote(
        n === 0
          ? `Already in ${name}!`
          : `Added ${n === 1 ? 'a song' : count(n, 'song')} to ${name} 🎉`,
      );
      onChanged();
    } catch (err) {
      setNote(message(err));
    }
    setOpen('closed');
  };
  return (
    <span className="addtoplaylist">
      <button
        className={`button button--ghost ${small ? 'button--small' : ''}`}
        aria-expanded={open !== 'closed'}
        aria-label={ariaLabel}
        title={ariaLabel}
        onClick={() => {
          setNote(null);
          setOpen(open === 'closed' ? 'pick' : 'closed');
        }}
      >
        {label}
      </button>
      {note && (
        // Scrolled to, in case the button was at the edge of the window.
        <span
          className="addtoplaylist__note muted"
          role="status"
          ref={(el) => el?.scrollIntoView({ block: 'nearest' })}
        >
          {note}
        </span>
      )}
      {open !== 'closed' && (
        <Modal label="Add to a playlist" onClose={() => setOpen('closed')}>
          {open === 'pick' ? (
            <div className="picker">
              <h3>Add to a playlist</h3>
              {library.playlists
                .filter((p) => !p.readOnly)
                .map((p) => (
                  <button
                    key={p.id}
                    className="button button--ghost"
                    onClick={() => void add(p.id, p.name)}
                  >
                    📜 {p.name}
                  </button>
                ))}
              <button className="button button--go" onClick={() => setOpen('new')}>
                <PlusIcon /> New playlist…
              </button>
              <button className="link" onClick={() => setOpen('closed')}>
                Cancel
              </button>
            </div>
          ) : (
            <NewPlaylist
              trackIds={trackIds}
              library={library}
              onCancel={() => setOpen('closed')}
              onCreated={(_, name) => {
                setNote(`Made ${name} 🎉`);
                setOpen('closed');
                onChanged();
              }}
            />
          )}
        </Modal>
      )}
    </span>
  );
}

type Undo = { label: string; run: () => Promise<PlaylistEditResult> };

/** Reorder, remove, rename and delete one playlist, with one step of undo. */
export function PlaylistEditor({
  playlistId,
  name,
  entries,
  readOnly = false,
  setEntries,
  onRenamed,
  onDeleted,
}: {
  playlistId: string;
  name: string;
  entries: PlaylistEntry[];
  /** Show and play it, but offer no changes. */
  readOnly?: boolean;
  setEntries: (e: PlaylistEntry[]) => void;
  onRenamed: (name: string) => void;
  onDeleted: () => void;
}) {
  const edit = useEdit();
  const [undo, setUndo] = useState<Undo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const apply = async (e: PlaylistEdit, next: Undo | null) => {
    setBusy(true);
    try {
      const r = await edit(e);
      if (r.entries) setEntries(r.entries);
      setUndo(next);
      setError(null);
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const move = (from: number, to: number) => {
    const entry = entries[from]!;
    void apply(
      { op: 'move', playlistId, entryId: entry.entryId, newIndex: to },
      {
        label: `moving ${entry.track.name}`,
        run: () => edit({ op: 'move', playlistId, entryId: entry.entryId, newIndex: from }),
      },
    );
  };

  const remove = (index: number) => {
    const entry = entries[index]!;
    void apply(
      { op: 'remove', playlistId, entryIds: [entry.entryId] },
      {
        label: `taking out ${entry.track.name}`,
        run: async () => {
          const added = await edit({ op: 'add', playlistId, trackIds: [entry.track.id] });
          const back = added.entries?.find((x) => x.track.id === entry.track.id);
          return back
            ? edit({ op: 'move', playlistId, entryId: back.entryId, newIndex: index })
            : added;
        },
      },
    );
  };

  const total = duration(entries.reduce((n, e) => n + e.track.durationMs, 0));

  return (
    <div className="playlisteditor">
      <div className="playlisteditor__bar">
        {renaming !== null ? (
          <form
            // Escape leaves the form, not the page.
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              setRenaming(null);
            }}
            onSubmit={(e) => {
              e.preventDefault();
              const n = renaming.trim();
              if (!n) return;
              const old = name;
              void apply(
                { op: 'rename', playlistId, name: n },
                {
                  label: 'the new name',
                  run: async () => {
                    const r = await edit({ op: 'rename', playlistId, name: old });
                    onRenamed(old);
                    return r;
                  },
                },
              ).then((ok) => ok && onRenamed(n));
              setRenaming(null);
            }}
          >
            <input
              className="search"
              value={renaming}
              maxLength={100}
              aria-label="New name"
              autoFocus
              onChange={(e) => setRenaming(e.target.value)}
            />
            <button className="button button--go button--small">Save</button>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={() => setRenaming(null)}
            >
              Cancel
            </button>
          </form>
        ) : (
          !readOnly && (
            <button
              className="button button--ghost button--small"
              onClick={() => setRenaming(name)}
            >
              ✏️ Rename
            </button>
          )
        )}
        {undo && (
          <button
            className="button button--ghost button--small"
            disabled={busy}
            onClick={() => {
              const u = undo;
              setUndo(null);
              setBusy(true);
              u.run()
                .then((r) => r.entries && setEntries(r.entries))
                .catch((err) => setError(message(err)))
                .finally(() => setBusy(false));
            }}
          >
            ↩️ Undo {undo.label}
          </button>
        )}
        <span className="muted">
          {count(entries.length, 'song')}
          {total && ` · ${total}`}
        </span>
        {!readOnly && (
          <Confirm
            label="🗑️ Delete playlist"
            question={`Really delete ${name}?`}
            yes="Yes, delete it"
            no="No, keep it"
            onYes={() =>
              edit({ op: 'delete', playlistId }).then(onDeleted, (err) => setError(message(err)))
            }
          />
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {entries.length === 0 ? (
        <p className="muted">
          No songs yet. Open an album and press <PlaylistAddIcon /> Add to a playlist, or find songs
          in Search.
        </p>
      ) : (
        <ol className="tracks">
          {entries.map((e, i) => (
            <li key={e.entryId} className="track track--edit">
              <span className="track__no">{i + 1}</span>
              <span className="track__title">{e.track.name}</span>
              <span className="track__artist muted">{e.track.artists.join(', ')}</span>
              <span className="track__time muted">{duration(e.track.durationMs)}</span>
              <span className="track__tools">
                <PlayButton track={e.track} />
                {!readOnly && (
                  <>
                    <button
                      className="iconbutton"
                      aria-label={`Move ${e.track.name} up`}
                      disabled={busy || i === 0}
                      onClick={() => move(i, i - 1)}
                    >
                      ▲
                    </button>
                    <button
                      className="iconbutton"
                      aria-label={`Move ${e.track.name} down`}
                      disabled={busy || i === entries.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      ▼
                    </button>
                    <button
                      className="iconbutton"
                      aria-label={`Take ${e.track.name} out`}
                      disabled={busy}
                      onClick={() => remove(i)}
                    >
                      ✕
                    </button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
