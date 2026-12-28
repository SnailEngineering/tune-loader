import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { previewUrl, type Options } from '@shared/ipc';
import type { Track } from '@shared/library';
import { NoteIcon } from './components/icons';

/**
 * Song preview (PLAN Q22): one <audio> for the whole app, streamed through jfaudio:// so the
 * token stays in main. A grown-up sets how loud it is, so headphones never blast.
 */

interface PlayerCtx {
  track: Track | null;
  playing: boolean;
  failed: boolean;
  play: (t: Track) => void;
  toggle: () => void;
  stop: () => void;
}

const Ctx = createContext<PlayerCtx | null>(null);

export function usePlayer(): PlayerCtx | null {
  return useContext(Ctx);
}

export function PlayerProvider({
  options: { previewVolume, previewSeconds },
  children,
}: {
  options: Pick<Options, 'previewVolume' | 'previewSeconds'>;
  children: ReactNode;
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [track, setTrack] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  /** How many times a song has been asked for again. */
  const retries = useRef(0);

  useEffect(() => {
    const a = new Audio();
    a.addEventListener('playing', () => {
      setPlaying(true);
      setFailed(false);
    });
    a.addEventListener('pause', () => setPlaying(false));
    a.addEventListener('ended', () => setPlaying(false));
    a.addEventListener('error', () => {
      setPlaying(false);
      setFailed(true);
    });
    audio.current = a;
    return () => {
      a.pause();
      a.removeAttribute('src');
      a.load();
    };
  }, []);

  useEffect(() => {
    audio.current!.volume = previewVolume;
  }, [previewVolume]);

  // Only a taste of each song, if a grown-up wants that. Playing it again starts it over.
  const from = track?.previewFrom?.startS ?? 0;
  useEffect(() => {
    const a = audio.current!;
    if (!previewSeconds) return;
    const check = () => {
      if (a.currentTime < from + previewSeconds) return;
      a.pause();
      a.currentTime = from;
    };
    a.addEventListener('timeupdate', check);
    return () => a.removeEventListener('timeupdate', check);
  }, [previewSeconds, from]);

  const play = (t: Track) => {
    const a = audio.current;
    if (!a) return;
    const another = track?.id !== t.id;
    if (!another && !failed && !a.paused) return a.pause();
    if (failed) retries.current++;
    if (another || failed) a.src = previewUrl(t, retries.current);
    setTrack(t);
    setFailed(false);
    a.play().catch((err: unknown) => {
      // Paused, stopped or on to another song before it began: nothing is wrong.
      if (!(err instanceof DOMException && err.name === 'AbortError')) setFailed(true);
    });
  };

  const value: PlayerCtx = {
    track,
    playing,
    failed,
    play,
    toggle: () => track && play(track),
    stop: () => {
      const a = audio.current;
      if (a) {
        a.pause();
        a.removeAttribute('src');
        a.load();
      }
      setTrack(null);
      setPlaying(false);
      // `failed` stays, for the next song asked for to get an address of its own.
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** ▶/⏸ for one song row. */
export function PlayButton({ track }: { track: Track }) {
  const player = usePlayer();
  if (!player) return null;
  const mine = player.track?.id === track.id;
  const on = mine && player.playing;
  return (
    <button
      className={`iconbutton ${on ? 'iconbutton--on' : ''}`}
      aria-label={on ? `Pause ${track.name}` : `Play ${track.name}`}
      aria-pressed={on}
      onClick={() => player.play(track)}
    >
      {on ? '⏸' : '▶'}
    </button>
  );
}

/** The bar at the bottom while a song is previewing. */
export function MiniPlayer({ style }: { style?: CSSProperties }) {
  const player = usePlayer();
  if (!player?.track) return null;
  const { track } = player;
  return (
    <div className="miniplayer" role="region" aria-label="Now playing" style={style}>
      <button
        className="iconbutton"
        aria-label={player.playing ? 'Pause' : 'Play'}
        onClick={player.toggle}
      >
        {player.playing ? '⏸' : '▶'}
      </button>
      <span className="miniplayer__title">
        <NoteIcon /> <strong>{track.name}</strong>{' '}
        <span className="muted">{track.artists.join(', ') || track.albumArtist}</span>
      </span>
      {player.failed && (
        <span className="muted" role="status">
          Can't play this one here.
        </span>
      )}
      <button className="iconbutton" aria-label="Stop" onClick={player.stop}>
        ✕
      </button>
    </div>
  );
}
