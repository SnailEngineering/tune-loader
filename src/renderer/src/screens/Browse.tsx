import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  CardContentsView,
  CardSelectionView,
  CardView,
  LibraryView,
  Options,
  OtherStuffView,
  ProfileView,
} from '@shared/ipc';
import type {
  AlbumSummary,
  ArtistSummary,
  PlaylistSummary,
  SearchResults,
  Track,
} from '@shared/library';
import { searchIndex, searchLibrary } from '@shared/search';
import { Grid, TileBox } from '../components/Grid';
import { JumpToLetter } from '../components/JumpToLetter';
import { Modal } from '../components/Modal';
import { usePlaces } from '../place';
import { useAsked, type Asked } from '../useAsked';
import { useLibrary } from '../useLibrary';
import { kidStyle } from '../colors';
import {
  biggestFirst,
  finishHint,
  loadLabel,
  pickLine,
  pickSize,
  sharedLine,
  takeOutQuestion,
} from '../pickText';
import { AVATARS, api, kidMessage } from '../api';
import { about, count, duration, fullness, room, size } from '../words';
import { meter } from '../space';
import { Cover } from '../components/Cover';
import { TryAgain } from '../components/TryAgain';
import { CardIcon, NoteIcon, PlaylistAddIcon, PlusIcon, Spinner } from '../components/icons';
import { CardProvider, useCard } from '../cardContext';
import { MiniPlayer, PlayerProvider, PlayButton, usePlayer } from '../player';
import { AddToPlaylist, NewPlaylist, PlaylistEditor } from './Playlists';
import { SyncProgress, SyncResult } from './SyncScreen';

type Tab = 'new' | 'albums' | 'books' | 'artists' | 'playlists' | 'search' | 'mycard';
type View =
  | { kind: 'tab'; tab: Tab }
  | { kind: 'album'; album: AlbumSummary; from: View }
  | { kind: 'artist'; artistId: string; artistName: string; from: View }
  | { kind: 'playlist'; playlistId: string; name: string; readOnly?: boolean; from: View };

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'new', label: 'New!', icon: '✨' },
  { id: 'albums', label: 'Albums', icon: '💿' },
  { id: 'artists', label: 'Artists', icon: '🎤' },
  { id: 'playlists', label: 'Playlists', icon: '📜' },
  { id: 'search', label: 'Search', icon: '🔍' },
];
const BOOKS_TAB = { id: 'books' as const, label: 'Audiobooks', icon: '📚' };
const isBook = (a: AlbumSummary) => a.kind === 'book';

type BrowseProps = {
  profile: ProfileView;
  card: CardView | null;
  options: Options;
  onSwitchKid: () => void;
  onEject: (card: CardView) => void;
};

export function Browse(props: BrowseProps) {
  return (
    <CardProvider card={props.card}>
      <PlayerProvider options={props.options}>
        <BrowseInner {...props} />
        <MiniPlayer style={kidStyle(props.profile.color)} />
      </PlayerProvider>
    </CardProvider>
  );
}

/**
 * "Take my card out", asking first when what was picked isn't on the card yet. It never keeps
 * anyone from taking it.
 */
function TakeOut({
  waiting,
  onLoad,
  onTakeOut,
}: {
  waiting: CardContentsView['worthLoading'];
  onLoad: () => void;
  onTakeOut: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const close = () => setAsking(false);
  return (
    <>
      <button
        className="button button--ghost button--small"
        title="Take my card out"
        onClick={() => (waiting ? setAsking(true) : onTakeOut())}
      >
        <span aria-hidden>⏏</span>
        {/* Only the symbol shows in a narrow window. */}
        <span className="cardinfo__words"> Take my card out</span>
      </button>
      {asking && (
        <Modal label="Load your card first?" onClose={close}>
          <div className="picker">
            <h3>Load your card first?</h3>
            <p>{takeOutQuestion(waiting)}</p>
            <button
              className="button button--go"
              onClick={() => {
                close();
                onLoad();
              }}
            >
              🚀 Load first
            </button>
            <button
              className="button button--ghost"
              onClick={() => {
                close();
                onTakeOut();
              }}
            >
              Take it out anyway
            </button>
            <button className="link" onClick={close}>
              Go back
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function BrowseInner({ profile, card, onSwitchKid, onEject }: BrowseProps) {
  const cardCtx = useCard();
  const player = usePlayer();
  // Quiet while loading the card (PLAN Q22: auto-pause on sync).
  const syncing = !!cardCtx?.sync.running;
  useEffect(() => {
    if (syncing) player?.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a sync starts
  }, [syncing]);
  const { library, error, refreshed, ask } = useLibrary(syncing);
  const [chosen, setView] = useState<View | null>(null);
  const hasBooks = !!library?.albums.some(isBook);
  const onlyBooks = hasBooks && library!.albums.every(isBook);
  // Where to start is settled by the first music seen: more may turn up while a kid is looking.
  const [start, setStart] = useState<Tab | null>(null);
  if (!start && library?.albums.length) setStart(onlyBooks ? 'books' : 'albums');
  const view = chosen ?? { kind: 'tab' as const, tab: start ?? 'albums' };
  const places = usePlaces(chosen);
  /** Open a page by its tile, to come back to it. */
  const open = (key: string, next: View & { from: View }) => {
    places.leave(next.from, key);
    setView(next);
  };

  // Escape goes back, unless something nearer wanted it.
  const from = 'from' in view ? view.from : null;
  const busy = !!(cardCtx?.sync.running || cardCtx?.sync.outcome);
  useEffect(() => {
    if (!from || busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.repeat) return;
      if (document.querySelector('dialog[open]')) return;
      if ((e.target as Element).closest('input, textarea, select')) return;
      setView(from);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [from, busy]);

  useEffect(() => {
    if (refreshed) void cardCtx?.check();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- not on every render
  }, [refreshed, card?.volumeId]);

  const tab = view.kind === 'tab' ? view.tab : null;
  // The tabs scroll sideways when they don't all fit: keep the current one in sight.
  const tabBar = useRef<HTMLElement>(null);
  // Sideways only: the page must stay where the reader is.
  useEffect(() => {
    const bar = tabBar.current;
    const on = bar?.querySelector('[aria-current="true"]')?.getBoundingClientRect();
    if (!bar || !on) return;
    const { left, right } = bar.getBoundingClientRect();
    if (on.left < left) bar.scrollLeft += on.left - left - 6;
    else if (on.right > right) bar.scrollLeft += on.right - right + 6;
  }, [tab, library]);

  // What was said about a pick belongs to the page it was made on.
  useEffect(() => {
    cardCtx?.dismissError();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the page changes
  }, [chosen]);
  const closeError = () => {
    cardCtx?.dismissError();
    // The button goes with the message: don't leave the keyboard at the top of the page.
    // The current tab (My card's is by the card's buttons), or on a page without one the first.
    const to =
      document.querySelector<HTMLElement>('.topbar .tab--on') ??
      tabBar.current?.querySelector('button');
    to?.focus({ preventScroll: true });
  };

  if (cardCtx?.sync.running)
    return <SyncProgress progress={cardCtx.sync.progress} onCancel={cardCtx.cancelSync} />;
  if (cardCtx?.sync.outcome)
    return (
      <SyncResult
        outcome={cardCtx.sync.outcome}
        onDone={cardCtx.dismissOutcome}
        onTakeOut={card ? () => onEject(card) : undefined}
      />
    );

  const contents = cardCtx?.contents;
  const tabs = hasBooks ? [...TABS, BOOKS_TAB] : TABS;

  return (
    <div className="browse" style={kidStyle(profile.color)}>
      <header className="topbar">
        <div className="topbar__row">
          <button className="kidchip" onClick={onSwitchKid} title={`${profile.name}: switch kid`}>
            <span>{AVATARS[profile.avatar] ?? '🙂'}</span>
            <span className="kidchip__name">
              {profile.name}'s {card ? 'card' : 'music'}
            </span>
          </button>
          {card && (
            <span className="cardinfo" data-testid="card-info">
              <button
                className={`tab mycardtab ${tab === 'mycard' ? 'tab--on' : ''}`}
                aria-current={tab === 'mycard'}
                onClick={() => setView({ kind: 'tab', tab: 'mycard' })}
              >
                <CardIcon />
                <span>
                  My card{' '}
                  {contents && <span className="cardinfo__free">{room(contents.roomBytes)}</span>}
                </span>
              </button>
              {contents && loadLabel(contents) && (
                <button className="button button--go" onClick={() => void cardCtx?.startSync()}>
                  {loadLabel(contents)}
                </button>
              )}
              <TakeOut
                waiting={contents?.worthLoading ?? null}
                onLoad={() => void cardCtx?.startSync()}
                onTakeOut={() => onEject(card)}
              />
            </span>
          )}
        </div>
        <div className="topbar__row">
          {/* Up here, so it is in reach however far down the page is. */}
          {from && (
            <button className="button button--ghost back" onClick={() => setView(from)}>
              ← Back
            </button>
          )}
          <nav className="tabs" aria-label="Browse" ref={tabBar}>
            {tabs.map((t) => (
              <button
                key={t.id}
                className={`tab ${tab === t.id ? 'tab--on' : ''}`}
                aria-current={tab === t.id}
                onClick={() => setView({ kind: 'tab', tab: t.id })}
              >
                <span aria-hidden>{t.icon}</span> {t.label}
              </button>
            ))}
          </nav>
        </div>
        {cardCtx?.error && (
          <div className="topbar__error" key={cardCtx.error.id}>
            <p role="alert">{cardCtx.error.text}</p>
            <button className="iconbutton" aria-label="Close this message" onClick={closeError}>
              ✕
            </button>
          </div>
        )}
      </header>
      {library?.offline && (
        <div className="banner banner--ask">
          <p role="status">Can't reach the music computer. You can still look around.</p>
          <TryAgain onTry={ask} />
        </div>
      )}
      {library?.signedOut && (
        <p className="banner" role="status">
          Ask a grown-up to sign you in again. You can still look around.
        </p>
      )}
      {library?.booksProblem === 'signed-out' && (
        <p className="banner" role="status">
          Ask a grown-up to sign in to your audiobooks again.
        </p>
      )}
      {library?.booksProblem === 'offline' && !library.offline && (
        <div className="banner banner--ask">
          <p role="status">Can't reach the audiobooks right now. Your music still works.</p>
          <TryAgain onTry={ask} />
        </div>
      )}
      {contents?.interrupted && (
        <p className="banner" role="status">
          Last time, loading stopped before it was finished. Press the rocket to finish it.
        </p>
      )}
      {error && !library && (
        <div className="banner banner--error banner--ask">
          <p role="alert">{error}</p>
          <TryAgain onTry={ask} />
        </div>
      )}
      <section className="content">
        {!library && !error && (
          <p className="muted">Loading music… The first time can take a few minutes.</p>
        )}
        {library && (
          <ViewBody
            view={view}
            library={library}
            refreshed={refreshed}
            setView={setView}
            open={open}
            forget={places.forget}
            onLibraryChanged={() => void ask()}
          />
        )}
      </section>
    </div>
  );
}

function ViewBody({
  view,
  library,
  refreshed,
  setView,
  open,
  forget,
  onLibraryChanged,
}: {
  view: View;
  library: LibraryView;
  /** Goes up with each answer from the source, for the open page to ask again too. */
  refreshed: number;
  setView: (v: View) => void;
  open: (key: string, next: View & { from: View }) => void;
  forget: (from: View) => void;
  onLibraryChanged: () => void;
}) {
  const openAlbum = (album: AlbumSummary) =>
    open(`album:${album.id}`, { kind: 'album', album, from: view });
  const openArtist = (a: ArtistSummary) =>
    open(`artist:${a.id}`, { kind: 'artist', artistId: a.id, artistName: a.name, from: view });
  const openPlaylist = (p: PlaylistSummary) =>
    open(`playlist:${p.id}`, {
      kind: 'playlist',
      playlistId: p.id,
      name: p.name,
      readOnly: p.readOnly,
      from: view,
    });
  // Kept here so Back from a page returns to the same search, with what the server found.
  const [term, setTerm] = useState('');
  const [asked, setAsked] = useState<Answered | null>(null);
  switch (view.kind) {
    case 'album':
      return (
        <AlbumPage
          key={view.album.id}
          album={view.album}
          library={library}
          refreshed={refreshed}
          onLibraryChanged={onLibraryChanged}
        />
      );
    case 'playlist':
      return (
        <PlaylistPage
          key={view.playlistId}
          playlistId={view.playlistId}
          name={view.name}
          readOnly={view.readOnly}
          refreshed={refreshed}
          offline={library.offline}
          onDeleted={() => {
            forget(view.from);
            setView(view.from);
          }}
          onLibraryChanged={onLibraryChanged}
        />
      );
    case 'artist': {
      const albums = library.albums.filter(
        (a) => a.albumArtistIds.includes(view.artistId) || a.albumArtist === view.artistName,
      );
      return (
        <>
          <PageTitle>{view.artistName}</PageTitle>
          <AlbumGrid albums={albums} onOpen={openAlbum} />
        </>
      );
    }
    case 'tab':
      switch (view.tab) {
        case 'albums':
        case 'books': {
          const albums = library.albums.filter((a) => isBook(a) === (view.tab === 'books'));
          return (
            <>
              <LongList kind="album" items={albums} />
              <AlbumGrid albums={albums} onOpen={openAlbum} />
            </>
          );
        }
        case 'new':
          return (
            <AlbumGrid
              albums={[...library.albums]
                .sort((a, b) => (b.addedAt ?? '').localeCompare(a.addedAt ?? ''))
                .slice(0, 30)}
              onOpen={openAlbum}
            />
          );
        case 'artists':
          return (
            <>
              <LongList kind="artist" items={library.artists} />
              <ArtistGrid artists={library.artists} onOpen={openArtist} />
            </>
          );
        case 'playlists':
          return (
            <PlaylistsTab
              library={library}
              onCreated={(playlistId, name, waiting) => {
                onLibraryChanged();
                // A kid who has moved on stays where they went.
                if (waiting) setView({ kind: 'playlist', playlistId, name, from: view });
              }}
            >
              {library.playlists.length ? (
                <PlaylistGrid playlists={library.playlists} onOpen={openPlaylist} />
              ) : (
                <p className="muted">No playlists yet. Make one!</p>
              )}
            </PlaylistsTab>
          );
        case 'search':
          return (
            <SearchView
              term={term}
              setTerm={setTerm}
              asked={asked}
              setAsked={setAsked}
              onOpen={openAlbum}
              onOpenArtist={openArtist}
              onOpenPlaylist={openPlaylist}
              library={library}
              onLibraryChanged={onLibraryChanged}
            />
          );
        case 'mycard':
          return <MyCard library={library} />;
      }
  }
}

function PlaylistsTab({
  library,
  children,
  onCreated,
}: {
  library: LibraryView;
  children: ReactNode;
  onCreated: (playlistId: string, name: string, waiting: boolean) => void;
}) {
  const [making, setMaking] = useState(false);
  return (
    <>
      {making ? (
        <NewPlaylist library={library} onCreated={onCreated} onCancel={() => setMaking(false)} />
      ) : (
        <button className="button button--go newbutton" onClick={() => setMaking(true)}>
          <PlusIcon /> New playlist
        </button>
      )}
      {children}
    </>
  );
}

function AlbumGrid({
  albums,
  onOpen,
}: {
  albums: AlbumSummary[];
  onOpen: (a: AlbumSummary) => void;
}) {
  if (!albums.length) return <p className="muted">Nothing here yet.</p>;
  return (
    <Grid>
      {albums.map((a) => (
        // Boxed also without a card: tiles rebuilt when it is read would lose focus and covers.
        <TileBox key={a.id}>
          <button data-key={`album:${a.id}`} className="tile" onClick={() => onOpen(a)}>
            <OnCardBadge id={a.id} quiet />
            <Cover id={a.id} tag={a.imageTag} label={a.name} />
            <span className="tile__title">{a.name}</span>
            <span className="tile__sub">{a.albumArtist}</span>
          </button>
          <QuickPick album={a} />
        </TileBox>
      ))}
    </Grid>
  );
}

function ArtistGrid({
  artists,
  onOpen,
}: {
  artists: ArtistSummary[];
  onOpen: (a: ArtistSummary) => void;
}) {
  return (
    <Grid>
      {artists.map((a) => (
        <button key={a.id} data-key={`artist:${a.id}`} className="tile" onClick={() => onOpen(a)}>
          <Cover id={a.id} tag={a.imageTag} label={a.name} />
          <span className="tile__title">{a.name}</span>
        </button>
      ))}
    </Grid>
  );
}

function PlaylistGrid({
  playlists,
  onOpen,
}: {
  playlists: PlaylistSummary[];
  onOpen: (p: PlaylistSummary) => void;
}) {
  return (
    <Grid>
      {playlists.map((p) => (
        <button key={p.id} data-key={`playlist:${p.id}`} className="tile" onClick={() => onOpen(p)}>
          <OnCardBadge id={p.id} />
          <Cover id={p.id} tag={p.imageTag} label={p.name} />
          <span className="tile__title">{p.name}</span>
          {p.trackCount !== undefined && (
            <span className="tile__sub">{count(p.trackCount, 'song')}</span>
          )}
        </button>
      ))}
    </Grid>
  );
}

/** A way to jump about, for a list too long to scroll through. */
function LongList({
  kind,
  items,
}: {
  kind: 'album' | 'artist';
  items: { id: string; sortName: string }[];
}) {
  if (items.length <= 100) return null;
  return <JumpToLetter items={items.map((i) => ({ ...i, key: `${kind}:${i.id}` }))} />;
}

/** A page's heading: where its reader starts. */
function PageTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="pagetitle" tabIndex={-1}>
      {children}
    </h2>
  );
}

function TrackList({ tracks, extra }: { tracks: Track[]; extra?: (t: Track) => ReactNode }) {
  const multiDisc = new Set(tracks.map((t) => t.discNumber ?? 1)).size > 1;
  return (
    <ol className="tracks">
      {tracks.map((t) => (
        <li key={t.id} className="track">
          <span className="track__no">
            {multiDisc && t.discNumber ? `${t.discNumber}-` : ''}
            {t.trackNumber ?? ''}
          </span>
          <span className="track__title">{t.name}</span>
          <span className="track__artist muted">{t.artists.join(', ')}</span>
          <span className="track__time muted">{duration(t.durationMs)}</span>
          <span className="track__tools">
            <PlayButton track={t} />
            {extra?.(t)}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** What there is to say about a page's songs besides the songs. */
function PageNote({
  page: { view, error, again },
  what,
  offline,
}: {
  page: Pick<Asked<{ fromCache: boolean }>, 'view' | 'error' | 'again'>;
  what: string;
  /** Then the banner has the button, which brings the page back too. */
  offline: boolean;
}) {
  if (!view && !error)
    return (
      <p className="muted" role="status">
        Loading {what}…
      </p>
    );
  if (view && !view.fromCache) return null;
  return (
    <div className="pagenote">
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : (
        <p className="muted" role="status">
          This is how it was last time. It may have changed.
        </p>
      )}
      {!offline && <TryAgain onTry={again} />}
    </div>
  );
}

function AlbumPage({
  album,
  library,
  refreshed,
  onLibraryChanged,
}: {
  album: AlbumSummary;
  library: LibraryView;
  refreshed: number;
  onLibraryChanged: () => void;
}) {
  const page = useAsked((from) => from.albumTracks(album.id), refreshed);
  const tracks = page.view?.tracks;
  return (
    <div className="albumpage">
      <div className="albumpage__head">
        <Cover id={album.id} tag={album.imageTag} size={500} label={album.name} />
        <div>
          <PageTitle>{album.name}</PageTitle>
          <p>{album.albumArtist}</p>
          {album.year && <p className="muted">{album.year}</p>}
          <PutOnCard type="MusicAlbum" id={album.id} name={album.name} />
          {tracks && !isBook(album) && (
            <AddToPlaylist
              trackIds={tracks.map((t) => t.id)}
              library={library}
              onChanged={onLibraryChanged}
            />
          )}
        </div>
      </div>
      <PageNote
        page={page}
        what={isBook(album) ? 'chapters' : 'songs'}
        offline={library.offline || (isBook(album) && library.booksProblem === 'offline')}
      />
      {tracks && (
        <TrackList
          tracks={tracks}
          extra={(t) =>
            !t.book && <SongTools song={t} library={library} onLibraryChanged={onLibraryChanged} />
          }
        />
      )}
    </div>
  );
}

function PlaylistPage({
  playlistId,
  name: initialName,
  readOnly,
  refreshed,
  offline,
  onDeleted,
  onLibraryChanged,
}: {
  playlistId: string;
  name: string;
  readOnly?: boolean;
  refreshed: number;
  offline: boolean;
  onDeleted: () => void;
  onLibraryChanged: () => void;
}) {
  const page = useAsked((from) => from.playlistEntries(playlistId), refreshed);
  const [name, setName] = useState(initialName);
  return (
    <div>
      <PageTitle>📜 {name}</PageTitle>
      <PutOnCard type="Playlist" id={playlistId} name={name} />
      <PageNote page={page} what="songs" offline={offline} />
      {page.view && (
        <PlaylistEditor
          playlistId={playlistId}
          name={name}
          entries={page.view.entries}
          // Changes would be made to a list that may have moved on.
          readOnly={readOnly || page.view.fromCache}
          setEntries={(entries) => page.set({ entries, fromCache: false })}
          onRenamed={(n) => {
            setName(n);
            onLibraryChanged();
          }}
          onDeleted={() => {
            onLibraryChanged();
            onDeleted();
          }}
        />
      )}
    </div>
  );
}

/** What the server said about a search, or that it couldn't be asked. */
type Answered = { q: string; results: SearchResults | null };

function SearchView({
  term,
  setTerm,
  asked,
  setAsked,
  onOpen,
  onOpenArtist,
  onOpenPlaylist,
  library,
  onLibraryChanged,
}: {
  term: string;
  setTerm: (term: string) => void;
  asked: Answered | null;
  setAsked: (a: Answered) => void;
  onOpen: (a: AlbumSummary) => void;
  onOpenArtist: (a: ArtistSummary) => void;
  onOpenPlaylist: (p: PlaylistSummary) => void;
  library: LibraryView;
  onLibraryChanged: () => void;
}) {
  // A key press shows first; the results follow, on a slow computer a moment later.
  const q = useDeferredValue(term.trim());
  const index = useMemo(() => searchIndex(library), [library]);
  const here = useMemo(() => searchLibrary(index, q), [index, q]);

  // The server is asked too, for songs and anything saved here doesn't know about.
  useEffect(() => {
    if (!q) return;
    let live = true;
    const t = setTimeout(() => {
      void api.search(q).then((r) => live && setAsked({ q, results: r.ok ? r.value : null }));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, setAsked]);

  // Only what was said about what's typed right now.
  const answer = q && asked?.q === q ? asked : null;
  const songs = answer?.results?.tracks ?? [];
  const extra = <T extends { id: string }>(theirs: T[] = [], ours: T[]) => {
    const have = new Set(ours.map((o) => o.id));
    return theirs.filter((t) => !have.has(t.id));
  };
  const moreAlbums = extra(answer?.results?.albums, here.albums);
  const moreArtists = extra(answer?.results?.artists, here.artists);
  const nothing =
    answer &&
    !songs.length &&
    !moreAlbums.length &&
    !moreArtists.length &&
    !here.albums.length &&
    !here.artists.length &&
    !here.playlists.length;
  const books = here.albums.filter(isBook);
  const music = here.albums.filter((a) => !isBook(a));

  return (
    <div>
      <input
        className="search"
        type="search"
        placeholder="Type to find music…"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
        autoFocus
        aria-label="Search"
      />
      {music.length > 0 && (
        <>
          <h3>Albums</h3>
          <AlbumGrid albums={music} onOpen={onOpen} />
        </>
      )}
      {books.length > 0 && (
        <>
          <h3>Audiobooks</h3>
          <AlbumGrid albums={books} onOpen={onOpen} />
        </>
      )}
      {here.artists.length > 0 && (
        <>
          <h3>Artists</h3>
          <ArtistGrid artists={here.artists} onOpen={onOpenArtist} />
        </>
      )}
      {here.playlists.length > 0 && (
        <>
          <h3>Playlists</h3>
          <PlaylistGrid playlists={here.playlists} onOpen={onOpenPlaylist} />
        </>
      )}
      {/* The server's answer comes later, so it goes underneath: nothing above may move. */}
      {moreAlbums.length > 0 && (
        <>
          <h3>More albums</h3>
          <AlbumGrid albums={moreAlbums} onOpen={onOpen} />
        </>
      )}
      {moreArtists.length > 0 && (
        <>
          <h3>More artists</h3>
          <ArtistGrid artists={moreArtists} onOpen={onOpenArtist} />
        </>
      )}
      {songs.length > 0 && (
        <>
          <h3>Songs</h3>
          <TrackList
            tracks={songs}
            extra={(t) => (
              <SongTools song={t} library={library} onLibraryChanged={onLibraryChanged} />
            )}
          />
        </>
      )}
      {answer && !answer.results && !nothing && (
        <p className="muted" role="status">
          Songs can't be searched right now. These are the albums, artists and playlists Tune Loader
          remembers.
        </p>
      )}
      {nothing && (
        <p className="muted">
          {answer.results
            ? `No music found for "${q}".`
            : `Nothing found for “${q}” in the music Tune Loader remembers.`}
        </p>
      )}
    </div>
  );
}

const BADGES = {
  on: ['✓', 'On my card'],
  adding: ['＋', 'Going on my card'],
  unfinished: ['…', 'Not finished yet'],
} as const;

/** `quiet`: for a screen reader only, where the tile's button already shows it. */
function OnCardBadge({ id, quiet }: { id: string; quiet?: boolean }) {
  const status = useCard()?.status(id);
  if (!status || status === 'removing') return null;
  const [mark, label] = BADGES[status];
  return (
    <span
      className={quiet ? 'visually-hidden' : `badge ${status === 'on' ? '' : 'badge--new'}`}
      role="img"
      aria-label={label}
    >
      {mark}
    </span>
  );
}

function PutOnCard({
  type,
  id,
  name,
}: {
  type: 'MusicAlbum' | 'Playlist';
  id: string;
  name: string;
}) {
  const card = useCard();
  if (!card) return <p className="muted">Put your card in to pick this.</p>;
  if (!card.contents) return null;
  const status = card.status(id);
  const on = status === 'on' || status === 'adding' || status === 'unfinished';
  const pending = card.pick(id)?.pending;
  const busy = card.checking(id);
  return (
    <div className="putoncard">
      {on ? (
        <button
          className="button button--ghost"
          aria-disabled={busy || undefined}
          onClick={() => void card.toggle({ type, id, name, on: false })}
        >
          {busy ? <Spinner /> : '✓'} On my card · Take it off
        </button>
      ) : (
        <button
          className="button button--go"
          aria-disabled={busy || undefined}
          onClick={() => void card.toggle({ type, id, name, on: true })}
        >
          {busy ? <Spinner /> : <PlusIcon />} Put on my card
        </button>
      )}
      {busy && !on && (
        <span className="muted later" role="status">
          Checking if it fits…
        </span>
      )}
      {status === 'adding' && <span className="muted">Press Load my card to copy it.</span>}
      {pending === 'finish' && (
        <span className="muted">
          {finishHint(card.contents, card.pick(id)?.key.startsWith('audiobookshelf:'))}
        </span>
      )}
      {pending === 'update' && (
        <span className="muted">This changed. Load your card to update it.</span>
      )}
      {status === 'removing' && (
        <span className="muted">Comes off next time you load your card.</span>
      )}
    </div>
  );
}

/** The button on an album's or book's tile. */
function QuickPick({ album }: { album: AlbumSummary }) {
  const card = useCard();
  if (!card?.contents) return null;
  const { id, name } = album;
  const status = card.status(id);
  const on = !!status && status !== 'removing';
  // Filled only once it is all on the card.
  const look = !on ? '' : status === 'on' ? 'iconbutton--on' : 'iconbutton--waiting';
  return (
    <button
      className={`iconbutton tilebox__pick ${look}`}
      aria-label={on ? `Take ${name} off my card` : `Put ${name} on my card`}
      aria-disabled={card.checking(id) || undefined}
      onClick={() => void card.toggle({ type: 'MusicAlbum', id, name, on: !on })}
    >
      {card.checking(id) ? <Spinner /> : !on ? <PlusIcon /> : status === 'unfinished' ? '…' : '✓'}
    </button>
  );
}

/** Puts one song on the card, or takes it off again. */
function PutSongOnCard({ song }: { song: Track }) {
  const card = useCard();
  if (!card?.contents) return null;
  const albumStatus = song.albumId ? card.status(song.albumId) : null;
  const status = card.status(song.id);
  const on = !!status && status !== 'removing';
  if (!on && albumStatus && albumStatus !== 'removing')
    return (
      <button className="iconbutton" disabled aria-label={`${song.name} goes with its album`}>
        ✓
      </button>
    );
  return (
    <button
      className={`iconbutton ${on ? 'iconbutton--on' : ''}`}
      aria-label={on ? `Take ${song.name} off my card` : `Put ${song.name} on my card`}
      aria-disabled={card.checking(song.id) || undefined}
      onClick={() =>
        void card.toggle({
          type: 'Audio',
          id: song.id,
          name: song.name,
          albumId: song.albumId || undefined,
          on: !on,
        })
      }
    >
      {card.checking(song.id) ? <Spinner /> : on ? '✓' : <PlusIcon />}
    </button>
  );
}

/** What can be done with a song, beside playing it. */
function SongTools({
  song,
  library,
  onLibraryChanged,
}: {
  song: Track;
  library: LibraryView;
  onLibraryChanged: () => void;
}) {
  return (
    <>
      <PutSongOnCard song={song} />
      <AddToPlaylist
        trackIds={[song.id]}
        library={library}
        label={<PlaylistAddIcon />}
        ariaLabel={`Add ${song.name} to a playlist`}
        small
        onChanged={onLibraryChanged}
      />
    </>
  );
}

function MyCard({ library }: { library: LibraryView }) {
  const card = useCard();
  // The order when it was asked for: sizes change as things come off, and rows mustn't jump.
  const [order, setOrder] = useState<string[] | null>(null);
  if (card?.unreadable)
    return (
      <div className="mycard" role="alert">
        <p>Couldn't read your card. Take it out, put it back in, or try again.</p>
        <button className="button button--go" onClick={() => void card.refresh()}>
          Try again
        </button>
      </div>
    );
  if (!card?.contents) return <p className="muted">Reading your card…</p>;
  const { contents } = card;
  const covers = new Map<string, string | undefined>([
    ...library.albums.map((a) => [a.id, a.imageTag] as const),
    ...library.playlists.map((p) => [p.id, p.imageTag] as const),
  ]);
  const { full, staying, coming } = meter(contents);
  const pct = Math.round(full);
  const at = (s: CardSelectionView) => {
    const i = order!.indexOf(s.key);
    return i < 0 ? order!.length : i;
  };
  const picks = order ? contents.selections.toSorted((a, b) => at(a) - at(b)) : contents.selections;
  const sharing = picks.some((s) => sharedLine(s) || s.size?.is === 'up-to');
  const toggle = (s: CardSelectionView, on: boolean) =>
    void card.toggle({
      type: s.type,
      id: s.id,
      name: s.name,
      on,
    });
  return (
    <div className="mycard">
      <div
        className="meter"
        role="meter"
        aria-label="Space on the card"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={`${pct}% full. ${fullness(full)}`}
      >
        <div className="meter__bar" style={{ width: `${staying}%` }} />
        <div className="meter__bar meter__bar--coming" style={{ width: `${coming}%` }} />
      </div>
      <p className="muted">
        {fullness(full)}
        {contents.pendingAddBytes > 0 && ` · ${about(contents.pendingAddBytes)} coming`} ·{' '}
        {room(contents.roomBytes)}
      </p>
      <div className="row">
        {loadLabel(contents) && (
          <button className="button button--go" onClick={() => void card.startSync()}>
            {loadLabel(contents)}
          </button>
        )}
        {picks.length > 1 && (
          <button
            className="button button--ghost button--small"
            aria-pressed={!!order}
            onClick={() => setOrder(order ? null : biggestFirst(picks))}
          >
            {order ? '✓ ' : ''}Biggest first
          </button>
        )}
      </div>
      {sharing && (
        <p className="muted">
          Songs that are in another pick too stay on your card when you take one off.
        </p>
      )}
      {picks.length === 0 ? (
        <p className="muted">
          Nothing picked yet. Find an album or a song and press <PlusIcon /> to put it on your card!
        </p>
      ) : (
        <ul className="plainlist">
          {picks.map((s) => (
            <li key={s.key} className="mycard__item">
              <Cover
                id={s.albumId ?? s.id}
                tag={covers.get(s.albumId ?? s.id)}
                label={s.name}
                size={100}
              />
              <span className="mycard__name">
                {s.type === 'Playlist' ? '📜 ' : ''}
                {s.name}
                <span className="muted">
                  {` · ${[pickLine(s), sharedLine(s)].filter(Boolean).join(' · ')}`}
                  {s.unavailable ? ' · not on the music computer any more' : ''}
                </span>
              </span>
              <span className="mycard__size">{pickSize(s)}</span>
              <button
                className="button button--ghost button--small"
                aria-disabled={card.checking(s.id) || undefined}
                onClick={() => toggle(s, s.pending === 'remove')}
              >
                {s.pending === 'remove' ? 'Keep it' : 'Take off'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <OtherStuff />
    </div>
  );
}

/** "Other stuff on my card" (PLAN §4.2 5a): things Tune Loader didn't put there. */
function OtherStuff() {
  const card = useCard();
  const [items, setItems] = useState<OtherStuffView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // All there is to do with these is make room, so the biggest is on top.
  const show = (found: OtherStuffView[]) => setItems(found.toSorted((a, b) => b.bytes - a.bytes));
  // Scans when the tab opens; the sync screen replaces this view, so it rescans after a load.
  useEffect(() => {
    let live = true;
    void api.otherStuff().then((r) => {
      if (!live) return;
      if (r.ok) show(r.value);
      else setError(kidMessage(r.error));
    });
    return () => {
      live = false;
    };
  }, []);
  if (error) return <p className="muted">{error}</p>;
  if (!items || items.length === 0) return null;
  const toggle = async (item: OtherStuffView) => {
    const r = await api.setOtherRemoval(item.id, !item.removing);
    if (r.ok) {
      show(r.value);
      await card?.refresh();
    } else setError(kidMessage(r.error));
  };
  return (
    <section aria-label="Other stuff on my card">
      <h2>Other stuff on my card</h2>
      <ul className="plainlist">
        {items.map((i) => (
          <li key={i.id} className="mycard__item">
            <span className="othericon" aria-hidden>
              {i.songs > 0 ? <NoteIcon /> : i.kind === 'folder' ? '📁' : '📄'}
            </span>
            <span className="mycard__name">
              {i.album ?? i.name}
              <span className="muted">
                {i.artist ? ` · ${i.artist}` : ''}
                {i.songs > 0
                  ? ` · ${count(i.songs, 'song')}`
                  : i.kind === 'folder'
                    ? ` · ${count(i.files, 'file')}`
                    : ''}
                {i.removing ? ' · Coming off' : ''}
              </span>
            </span>
            <span className="mycard__size">{size(i.bytes)}</span>
            <button className="button button--ghost button--small" onClick={() => void toggle(i)}>
              {i.removing ? 'Keep it' : 'Take off'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
