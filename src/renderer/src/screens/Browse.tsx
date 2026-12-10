import { useEffect, useState } from 'react';
import type { CardView, LibraryView, ProfileView } from '@shared/ipc';
import type { AlbumSummary, PlaylistEntry, SearchResults, Track } from '@shared/library';
import { AVATARS, api, formatDuration, isAppError, kidMessage, unwrap } from '../api';
import { Cover } from '../components/Cover';
import { gigabytes } from './Cards';

type Tab = 'new' | 'albums' | 'artists' | 'playlists' | 'search';
type View =
  | { kind: 'tab'; tab: Tab }
  | { kind: 'album'; album: AlbumSummary; from: View }
  | { kind: 'artist'; artistId: string; artistName: string; from: View }
  | { kind: 'playlist'; playlistId: string; name: string; from: View };

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'new', label: 'New!', icon: '✨' },
  { id: 'albums', label: 'Albums', icon: '💿' },
  { id: 'artists', label: 'Artists', icon: '🎤' },
  { id: 'playlists', label: 'Playlists', icon: '📜' },
  { id: 'search', label: 'Search', icon: '🔍' },
];

export function Browse({
  profile,
  card,
  onSwitchKid,
  onEject,
}: {
  profile: ProfileView;
  card: CardView | null;
  onSwitchKid: () => void;
  onEject: (card: CardView) => void;
}) {
  const [library, setLibrary] = useState<LibraryView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>({ kind: 'tab', tab: 'albums' });

  useEffect(() => {
    let live = true;
    const show = (r: Awaited<ReturnType<typeof api.library>>) => {
      if (!live) return;
      if (r.ok) {
        setLibrary(r.value);
        setError(null);
      } else {
        setError(kidMessage(r.error));
      }
    };
    // Cached library first (instant), then a refresh from the server.
    void api
      .library()
      .then(show)
      .then(() => api.refreshLibrary())
      .then(show);
    return () => {
      live = false;
    };
  }, [profile.id]);

  const tab = view.kind === 'tab' ? view.tab : null;

  return (
    <div className="browse" style={{ ['--kid-color' as string]: profile.color }}>
      <header className="topbar">
        <button className="kidchip" onClick={onSwitchKid} title="Switch kid">
          <span>{AVATARS[profile.avatar] ?? '🙂'}</span> {profile.name}'s {card ? 'card' : 'music'}
        </button>
        {card && (
          <span className="cardinfo" data-testid="card-info">
            💾 {gigabytes(card.freeBytes)} free
            <button className="button button--ghost button--small" onClick={() => onEject(card)}>
              ⏏ Eject
            </button>
          </span>
        )}
        <nav className="tabs" aria-label="Browse">
          {TABS.map((t) => (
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
      </header>
      {library?.offline && (
        <p className="banner" role="status">
          Can't reach the music computer. You can still look around.
        </p>
      )}
      {error && !library && (
        <p className="banner banner--error" role="alert">
          {error}
        </p>
      )}
      <section className="content">
        {!library && !error && <p className="muted">Loading music…</p>}
        {library && <ViewBody view={view} library={library} setView={setView} />}
      </section>
    </div>
  );
}

function ViewBody({
  view,
  library,
  setView,
}: {
  view: View;
  library: LibraryView;
  setView: (v: View) => void;
}) {
  const openAlbum = (album: AlbumSummary) => setView({ kind: 'album', album, from: view });
  switch (view.kind) {
    case 'album':
      return <AlbumPage album={view.album} onBack={() => setView(view.from)} />;
    case 'playlist':
      return (
        <PlaylistPage
          playlistId={view.playlistId}
          name={view.name}
          onBack={() => setView(view.from)}
        />
      );
    case 'artist': {
      const albums = library.albums.filter(
        (a) => a.albumArtistIds.includes(view.artistId) || a.albumArtist === view.artistName,
      );
      return (
        <>
          <BackButton onBack={() => setView(view.from)} />
          <h2>{view.artistName}</h2>
          <AlbumGrid albums={albums} onOpen={openAlbum} />
        </>
      );
    }
    case 'tab':
      switch (view.tab) {
        case 'albums':
          return <AlbumGrid albums={library.albums} onOpen={openAlbum} />;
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
            <div className="grid">
              {library.artists.map((a) => (
                <button
                  key={a.id}
                  className="tile"
                  onClick={() =>
                    setView({ kind: 'artist', artistId: a.id, artistName: a.name, from: view })
                  }
                >
                  <Cover id={a.id} tag={a.imageTag} label={a.name} />
                  <span className="tile__title">{a.name}</span>
                </button>
              ))}
            </div>
          );
        case 'playlists':
          return library.playlists.length ? (
            <div className="grid">
              {library.playlists.map((p) => (
                <button
                  key={p.id}
                  className="tile"
                  onClick={() =>
                    setView({ kind: 'playlist', playlistId: p.id, name: p.name, from: view })
                  }
                >
                  <Cover id={p.id} tag={p.imageTag} label={p.name} />
                  <span className="tile__title">{p.name}</span>
                  {p.trackCount !== undefined && (
                    <span className="tile__sub">{p.trackCount} songs</span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <p className="muted">No playlists yet.</p>
          );
        case 'search':
          return <SearchView onOpen={openAlbum} />;
      }
  }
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
    <div className="grid">
      {albums.map((a) => (
        <button key={a.id} className="tile" onClick={() => onOpen(a)}>
          <Cover id={a.id} tag={a.imageTag} label={a.name} />
          <span className="tile__title">{a.name}</span>
          <span className="tile__sub">{a.albumArtist}</span>
        </button>
      ))}
    </div>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <button className="button button--ghost back" onClick={onBack}>
      ← Back
    </button>
  );
}

function TrackList({ tracks }: { tracks: Track[] }) {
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
          <span className="track__time muted">{formatDuration(t.durationMs)}</span>
        </li>
      ))}
    </ol>
  );
}

function AlbumPage({ album, onBack }: { album: AlbumSummary; onBack: () => void }) {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    unwrap(api.albumTracks(album.id))
      .then((r) => live && setTracks(r.tracks))
      .catch((err) => live && setError(isAppError(err) ? kidMessage(err) : String(err)));
    return () => {
      live = false;
    };
  }, [album.id]);
  return (
    <div className="albumpage">
      <BackButton onBack={onBack} />
      <div className="albumpage__head">
        <Cover id={album.id} tag={album.imageTag} size={500} label={album.name} />
        <div>
          <h2>{album.name}</h2>
          <p>{album.albumArtist}</p>
          {album.year && <p className="muted">{album.year}</p>}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {tracks ? <TrackList tracks={tracks} /> : !error && <p className="muted">Loading songs…</p>}
    </div>
  );
}

function PlaylistPage({
  playlistId,
  name,
  onBack,
}: {
  playlistId: string;
  name: string;
  onBack: () => void;
}) {
  const [entries, setEntries] = useState<PlaylistEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    unwrap(api.playlistEntries(playlistId))
      .then(setEntries)
      .catch((err) => setError(isAppError(err) ? kidMessage(err) : String(err)));
  }, [playlistId]);
  return (
    <div>
      <BackButton onBack={onBack} />
      <h2>{name}</h2>
      {error && <p className="error">{error}</p>}
      {entries && <TrackList tracks={entries.map((e) => e.track)} />}
    </div>
  );
}

function SearchView({ onOpen }: { onOpen: (a: AlbumSummary) => void }) {
  const [term, setTerm] = useState('');
  const [found, setFound] = useState<{
    q: string;
    results: SearchResults | null;
    error: string | null;
  }>({
    q: '',
    results: null,
    error: null,
  });
  const q = term.trim();

  useEffect(() => {
    if (!q) return;
    let live = true;
    const t = setTimeout(() => {
      unwrap(api.search(q))
        .then((results) => live && setFound({ q, results, error: null }))
        .catch(
          (err) =>
            live &&
            setFound({ q, results: null, error: isAppError(err) ? kidMessage(err) : String(err) }),
        );
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  // Only show results for what's typed right now.
  const results = q && found.q === q ? found.results : null;
  const error = q && found.q === q ? found.error : null;
  const empty =
    results && !results.albums.length && !results.artists.length && !results.tracks.length;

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
      {error && <p className="error">{error}</p>}
      {empty && <p className="muted">No music found for "{term}".</p>}
      {results && results.albums.length > 0 && (
        <>
          <h3>Albums</h3>
          <AlbumGrid albums={results.albums} onOpen={onOpen} />
        </>
      )}
      {results && results.artists.length > 0 && (
        <>
          <h3>Artists</h3>
          <ul className="plainlist">
            {results.artists.map((a) => (
              <li key={a.id}>🎤 {a.name}</li>
            ))}
          </ul>
        </>
      )}
      {results && results.tracks.length > 0 && (
        <>
          <h3>Songs</h3>
          <TrackList tracks={results.tracks} />
        </>
      )}
    </div>
  );
}
