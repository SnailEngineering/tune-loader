import { useEffect, useState, type ReactNode } from 'react';
import type { AppState, Options, ParentStatusView } from '@shared/ipc';
import { api, isAppError, parentMessage, unwrap } from '../api';
import { PinSettings } from './PinPad';

const GB = 1024 ** 3;

type Choices<T> = readonly (readonly [T, string])[];

const THEMES = [
  ['system', '💻 Same as this computer'],
  ['light', '☀️ Light'],
  ['dark', '🌙 Dark'],
] as const;
const PLAYERS: Choices<string> = [
  ['innioasis-y2', 'Innioasis Y2'],
  ['generic', 'Other MP3 player'],
  ['very-basic', 'Very simple player'],
  ['modern', 'Modern player'],
];
const PLAYER_HINTS: Record<string, string> = {
  'innioasis-y2': 'Artist and album folders, large covers and playlists.',
  generic: 'Artist and album folders, small covers and playlists.',
  'very-basic': 'One folder per album and plain file names, without covers or playlists.',
  modern: 'Artist and album folders, large covers and playlists. AAC songs stay AAC.',
};
const QUALITY: Choices<number> = [
  [320_000, 'Best (320 kbps)'],
  [256_000, 'High (256)'],
  [192_000, 'Good (192)'],
  [128_000, 'Small files (128)'],
];
const VOLUMES: Choices<number> = [
  [0.3, 'Quiet'],
  [0.5, 'Medium'],
  [0.7, 'Normal'],
  [1, 'Full'],
];
const LENGTHS: Choices<number | null> = [
  [null, 'The whole song'],
  [30, '30 seconds'],
];
const CARD_SIZES: Choices<number> = [
  [256 * GB, '256 GB'],
  [512 * GB, '512 GB'],
  [1024 * GB, '1 TB'],
];

/** One setting: a few buttons, saved as soon as one is pressed. */
function Setting<T>({
  title,
  value,
  choices,
  other,
  onPick,
  children,
}: {
  title: string;
  value: T;
  choices: Choices<T>;
  /** Names a value that isn't one of the choices: the settings file may hold any. */
  other?: (value: T) => string;
  onPick: (value: T) => void;
  children?: ReactNode;
}) {
  const known = choices.some(([v]) => v === value);
  const all = known || !other ? choices : [...choices, [value, other(value)] as const];
  return (
    <section className="section">
      <h2>{title}</h2>
      <div className="row" role="group" aria-label={title}>
        {all.map(([v, label]) => (
          <button
            key={String(v)}
            className={`tab ${v === value ? 'tab--on' : ''}`}
            aria-pressed={v === value}
            onClick={() => v !== value && onPick(v)}
          >
            {label}
          </button>
        ))}
      </div>
      {children}
    </section>
  );
}

export function SettingsPage({
  state,
  onChanged,
  onBack,
}: {
  state: AppState;
  onChanged: () => void;
  onBack: () => void;
}) {
  const { options } = state;
  const [error, setError] = useState<string | null>(null);
  const [parent, setParent] = useState<ParentStatusView | null>(null);
  const refreshParent = () => void api.parentStatus().then(setParent);
  useEffect(refreshParent, []);
  const save = (saving: Promise<unknown>) => {
    setError(null);
    void saving.then(onChanged, (err: unknown) =>
      setError(isAppError(err) ? parentMessage(err) : String(err)),
    );
  };
  const set = (changes: Partial<Options>) => save(unwrap(api.setOptions(changes)));
  return (
    <main className="panel">
      <h1>Settings</h1>
      <button className="button button--ghost" onClick={onBack}>
        ← Back
      </button>
      {error && (
        <p role="alert" className="error settings__error">
          {error}
        </p>
      )}
      <Setting
        title="Light or dark"
        value={state.theme}
        choices={THEMES}
        onPick={(theme) => save(unwrap(api.setTheme(theme)))}
      />
      <Setting
        title="Music player"
        value={options.player}
        choices={PLAYERS}
        other={(id) => id}
        onPick={(player) => set({ player })}
      >
        <p className="muted">
          {PLAYER_HINTS[options.player]} For cards you set up from now on. Cards already in use stay
          as they are.
        </p>
      </Setting>
      <Setting
        title="Sound quality"
        value={options.bitrate}
        choices={QUALITY}
        other={(n) => `${Math.round(n / 1000)} kbps`}
        onPick={(bitrate) => set({ bitrate })}
      >
        <p className="muted">
          For songs that have to be converted, like FLAC. MP3s are copied as they are, and songs
          already on a card don't change. Jellyfin converts at 256 kbps at most, and audiobooks use
          128 at most.
        </p>
      </Setting>
      <Setting
        title="Listening volume in the app"
        value={options.previewVolume}
        choices={VOLUMES}
        other={(n) => `${Math.round(n * 100)}%`}
        onPick={(previewVolume) => set({ previewVolume })}
      />
      <Setting
        title="Playing a song in the app"
        value={options.previewSeconds}
        choices={LENGTHS}
        other={(n) => `${n} seconds`}
        onPick={(previewSeconds) => set({ previewSeconds })}
      />
      <Setting
        title="Largest card"
        value={options.maxCardBytes}
        choices={CARD_SIZES}
        other={(n) => `${Math.round(n / GB)} GB`}
        onPick={(maxCardBytes) => set({ maxCardBytes })}
      >
        <p className="muted">
          Bigger drives are left alone, so a backup drive can't be picked as a card by mistake.
        </p>
      </Setting>
      <section className="section">
        <h2>Grown-ups PIN</h2>
        {parent && <PinSettings pinSet={parent.pinSet} onChanged={refreshParent} />}
      </section>
    </main>
  );
}
