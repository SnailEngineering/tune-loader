/**
 * The typed contract between the renderer and main (PLAN §3.1).
 * The renderer only ever sees `window.api`, which implements `TuneLoaderApi`.
 * Fallible calls return `Result` because Electron strips custom fields from thrown errors.
 */
import type {
  AlbumSummary,
  ArtistSummary,
  PlaylistEntry,
  PlaylistSummary,
  SearchResults,
  Track,
} from './library';

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  arch: string;
}

export const LogLevels = ['error', 'warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LogLevels)[number];

/** Mirrors main's NetError codes plus app-level ones; the UI maps each to friendly text. */
export type ErrorCode =
  | 'unreachable'
  | 'tls-untrusted'
  | 'timeout'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'server-too-old'
  | 'server-error'
  | 'bad-response'
  | 'no-server'
  | 'no-profile'
  | 'invalid-input'
  | 'internal';

export interface AppError {
  code: ErrorCode;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

export interface ServerView {
  url: string;
  id: string;
  name: string;
  version: string;
}

export interface ProfileView {
  id: string;
  name: string;
  avatar: string;
  color: string;
  jellyfinUserName?: string;
  signedIn: boolean;
}

export interface AppState {
  server: ServerView | null;
  profiles: ProfileView[];
  activeProfileId: string | null;
}

export interface NewKidInput {
  name: string;
  avatar: string;
  color: string;
  jellyfinUserName: string;
  password: string;
}

export interface AccountWarning {
  code: 'is-admin' | 'no-download' | 'no-transcode';
}

export interface LibraryView {
  profileId: string;
  fetchedAt: string | null;
  /** True when the server couldn't be reached and this is the cached copy. */
  offline: boolean;
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
}

export interface TuneLoaderApi {
  ping(message: string): Promise<string>;
  appInfo(): Promise<AppInfo>;
  /** Forward a renderer log line to the main log file. */
  log(level: LogLevel, message: string): Promise<void>;

  getState(): Promise<AppState>;
  connectServer(url: string): Promise<Result<ServerView>>;
  addKid(input: NewKidInput): Promise<Result<{ profile: ProfileView; warnings: AccountWarning[] }>>;
  removeKid(profileId: string): Promise<Result<null>>;
  /** Temporary until card detection (Phase 2) chooses the profile from the inserted card. */
  setActiveProfile(profileId: string): Promise<Result<null>>;

  library(): Promise<Result<LibraryView>>;
  refreshLibrary(): Promise<Result<LibraryView>>;
  albumTracks(albumId: string): Promise<Result<{ tracks: Track[]; fromCache: boolean }>>;
  playlistEntries(playlistId: string): Promise<Result<PlaylistEntry[]>>;
  search(term: string): Promise<Result<SearchResults>>;
}

/** IPC channel names, one per `TuneLoaderApi` method. */
export const IpcChannels = {
  ping: 'app:ping',
  appInfo: 'app:info',
  log: 'app:log',
  getState: 'setup:state',
  connectServer: 'setup:connect-server',
  addKid: 'setup:add-kid',
  removeKid: 'setup:remove-kid',
  setActiveProfile: 'setup:set-active-profile',
  library: 'library:get',
  refreshLibrary: 'library:refresh',
  albumTracks: 'library:album-tracks',
  playlistEntries: 'library:playlist-entries',
  search: 'library:search',
} as const satisfies Record<keyof TuneLoaderApi, string>;

export type IpcChannel = (typeof IpcChannels)[keyof typeof IpcChannels];

/** Custom protocol for cover art served by main (token never reaches the renderer). */
export function coverUrl(itemId: string, imageTag: string | undefined, size = 300): string {
  const q = new URLSearchParams({ size: String(size) });
  if (imageTag) q.set('tag', imageTag);
  return `jfimg://cover/${encodeURIComponent(itemId)}?${q.toString()}`;
}
