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
import type { Theme } from './schemas/settings';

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
  | 'not-https'
  | 'tls-untrusted'
  | 'timeout'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'server-too-old'
  | 'server-error'
  | 'bad-response'
  | 'no-server'
  | 'source-in-use'
  | 'wrong-account'
  | 'plex-signed-out'
  | 'in-the-way'
  | 'damaged'
  | 'read-only'
  | 'convert-failed'
  | 'no-converter'
  | 'folder-missing'
  | 'folder-is-card'
  | 'network-address'
  | 'no-profile'
  | 'invalid-input'
  | 'card-busy'
  | 'card-full'
  | 'card-protected'
  | 'parent-locked'
  /** Another kid here has that account, and it only works for one. */
  | 'account-taken'
  | 'internal';

export interface AppError {
  code: ErrorCode;
  message: string;
  /** The kid it is about, by name. */
  kid?: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

/** A configured music source (docs/SOURCES.md). */
export interface SourceView {
  id: string;
  kind: 'jellyfin' | 'plex' | 'folder' | 'audiobookshelf';
  name: string;
  /** Its web address, or the folder's path. */
  location: string;
  version?: string;
}

export type ConnectSourceInput =
  | { kind: 'jellyfin'; url: string }
  /** One of the servers `pollPlexSignIn` returned. */
  | { kind: 'plex'; serverId: string }
  /** `sourceId` re-points an existing folder source (the library moved). */
  | { kind: 'folder'; path: string; sourceId?: string }
  /** `sourceId` changes the address of an existing one. */
  | { kind: 'audiobookshelf'; url: string; sourceId?: string };

/** A kid's sign-in on an Audiobookshelf source. */
export interface BooksAccountInput {
  sourceId: string;
  userName: string;
  password: string;
}

export type PlexSignInStatus =
  | { status: 'waiting' }
  | { status: 'expired' }
  | { status: 'ready'; servers: { id: string; name: string }[] };

/** What a grown-up can pick for a new kid on a Plex or folder source. */
export interface AccountChoices {
  plexUsers: { id: string; name: string; needsPin: boolean; isAdmin: boolean }[];
  folders: string[];
}

export interface ProfileView {
  id: string;
  name: string;
  avatar: string;
  color: string;
  sourceId?: string;
  /** Their user name on the source, or the folders they can see. */
  accountName?: string;
  signedIn: boolean;
  /** The folders a folder kid may see; empty = all of them. */
  folders?: string[];
  /** The server has stopped accepting their sign-in. They can still look around. */
  expired?: boolean;
  /** Audiobooks on top of their music. */
  books?: { sourceId: string; accountName: string; signedIn: boolean };
}

export interface ParentStatusView {
  pinSet: boolean;
  unlocked: boolean;
  /** > 0 while too many wrong tries keep the PIN pad closed. */
  lockedForMs: number;
}

export interface AppState {
  sources: SourceView[];
  profiles: ProfileView[];
  activeProfileId: string | null;
  /** The card the kid is working on (PLAN §4.2); null = browse-only. */
  activeCardVolumeId: string | null;
  sync: SyncStatusView;
  theme: Theme;
  options: Options;
  lastLoad: LastLoad | null;
  /** The old settings couldn't be read, so everything has to be set up again. */
  settingsLost?: boolean;
}

/** What a grown-up can set for this computer, besides the theme and the PIN. */
export interface Options {
  /** Preset for cards set up from now on; a card keeps the one it was set up with. */
  player: string;
  /** For songs that have to be converted, bits/s. */
  bitrate: number;
  /** How loud songs play in the app, 0 to 1. */
  previewVolume: number;
  /** Stop a song played in the app after this long; null = play all of it. */
  previewSeconds: number | null;
  /** Bigger drives are never taken for a card. */
  maxCardBytes: number;
}

/** The background sync, for screens that open while it runs (PLAN §5.6). */
export interface SyncStatusView {
  running: boolean;
  progress: SyncProgressView | null;
  /** The card was pulled out mid-load: loading resumes when this card comes back. */
  waitingFor: { cardId: string; name: string } | null;
}

/** Why a removable volume can't be used as a card (PLAN §3.6), for parent hints. */
export type CardProblem =
  | 'not-mounted'
  | 'system-volume'
  | 'not-removable'
  | 'virtual'
  | 'contains-app'
  | 'too-big'
  | 'read-only'
  | 'unsupported-fs'
  | 'holds-music'
  | 'music-unknown'
  | 'newer-list'
  | 'damaged-list'
  | 'unreadable';

export interface CardView {
  volumeId: string;
  label: string;
  mountPoint: string;
  fsType: string;
  sizeBytes: number;
  freeBytes: number;
  /** Set when the card has a valid Tune Loader manifest. */
  cardId: string | null;
  owner: { profileId: string; name: string; avatar: string; color: string } | null;
  /** The local profile that owns it (matched by profile ID or account), if any. */
  localProfileId: string | null;
  /** Non-empty when the volume is removable but not usable; such cards are view-only hints. */
  problems: CardProblem[];
  /** A card with no usable list, but a copy of it on this computer: whose, and how many songs. */
  restorable: { name: string; avatar: string; color: string; songs: number } | null;
}

/** What a grown-up can change about a kid. Their account stays. */
export interface EditKidInput {
  name: string;
  avatar: string;
  color: string;
  /** Folder kids only; empty = all the music. */
  folders?: string[];
}

/** Which account is the kid's own is already known: only what proves it is asked for. */
export type SignInKidInput =
  { kind: 'jellyfin'; userName: string; password: string } | { kind: 'plex'; pin?: string };

export interface NewKidInput {
  name: string;
  avatar: string;
  color: string;
  account:
    | { kind: 'jellyfin'; sourceId: string; userName: string; password: string }
    | { kind: 'plex'; sourceId: string; userId: string; pin?: string }
    | { kind: 'folder'; sourceId: string; folders: string[] }
    | ({ kind: 'audiobookshelf' } & BooksAccountInput);
}

export interface AccountWarning {
  code: 'is-admin' | 'no-download' | 'no-transcode' | 'no-converter' | 'shared-account';
}

export interface LibraryView {
  profileId: string;
  fetchedAt: string | null;
  /** True when the server couldn't be reached and this is the cached copy. */
  offline: boolean;
  /** `library()` had nothing saved and has just asked the source: no need to ask again. */
  fresh?: boolean;
  /** The saved copy, because the server no longer accepts this kid's sign-in. */
  signedOut?: boolean;
  /** The music is fine but the audiobooks aren't (they may be the cached copy). */
  booksProblem?: 'offline' | 'signed-out';
  albums: AlbumSummary[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
}

/** A newer published release (Grown-ups banner). */
export interface UpdateView {
  version: string;
  pageUrl: string;
  /** The installer for this computer, when the release has one. */
  downloadUrl: string | null;
  fileName: string | null;
}

export interface TuneLoaderApi {
  ping(message: string): Promise<string>;
  appInfo(): Promise<AppInfo>;
  /** Forward a renderer log line to the main log file. */
  log(level: LogLevel, message: string): Promise<void>;

  getState(): Promise<AppState>;
  /** Add a music source, or update the one with the same ID. */
  connectSource(input: ConnectSourceInput): Promise<Result<SourceView>>;
  /** Forget a source. Refused while a kid uses it. */
  removeSource(sourceId: string): Promise<Result<null>>;
  /** The system's folder picker; null if cancelled. */
  pickFolder(): Promise<Result<string | null>>;
  /** Open Plex's sign-in page in the browser, then poll until the grown-up is done there. */
  startPlexSignIn(): Promise<Result<null>>;
  pollPlexSignIn(): Promise<Result<PlexSignInStatus>>;
  accountChoices(sourceId: string): Promise<Result<AccountChoices>>;
  addKid(input: NewKidInput): Promise<Result<{ profile: ProfileView; warnings: AccountWarning[] }>>;
  removeKid(profileId: string): Promise<Result<null>>;
  editKid(profileId: string, changes: EditKidInput): Promise<Result<ProfileView>>;
  setTheme(theme: Theme): Promise<Result<null>>;
  setOptions(changes: Partial<Options>): Promise<Result<null>>;
  /** A new sign-in for the same account, when the server stopped accepting the old one. */
  signInKid(
    profileId: string,
    account: SignInKidInput,
  ): Promise<Result<{ profile: ProfileView; warnings: AccountWarning[] }>>;
  /** Give a kid audiobooks as well as music, sign them in again, or (null) take them away. */
  setKidBooks(
    profileId: string,
    account: BooksAccountInput | null,
  ): Promise<Result<{ profile: ProfileView; warnings: AccountWarning[] }>>;
  /** Grown-ups PIN (PLAN Phase 5): status, unlock, lock again, set/change/remove. */
  parentStatus(): Promise<ParentStatusView>;
  unlockParent(pin: string): Promise<Result<ParentStatusView>>;
  lockParent(): Promise<Result<null>>;
  setParentPin(pin: string | null): Promise<Result<ParentStatusView>>;
  /** Newer release on GitHub, if any (checked at start and daily). */
  updateStatus(): Promise<UpdateView | null>;
  /** One was found while the window was open. Returns an unsubscribe function. */
  onUpdateFound(listener: (update: UpdateView) => void): () => void;
  /** Open that release's download in the browser. */
  openUpdate(): Promise<Result<null>>;
  /** Show the log file, for working out what went wrong (grown-ups only). */
  openLog(): Promise<Result<null>>;
  /** Browse-only mode without a card ("just look around"). */
  setActiveProfile(profileId: string): Promise<Result<null>>;

  cards(): Promise<CardView[]>;
  /** Work on this card: makes its owner the active kid. */
  selectCard(volumeId: string): Promise<Result<null>>;
  /** "Whose card is this?": write a manifest making `profileId` the owner. */
  claimCard(volumeId: string, profileId: string): Promise<Result<CardView>>;
  /** Put a card's list back from this computer's copy. */
  restoreCard(volumeId: string): Promise<Result<null>>;
  /** Grown-ups: make a card with a damaged list new again for `profileId`. Its music stays. */
  startCardOver(volumeId: string, profileId: string): Promise<Result<null>>;
  /** Eject these; says for each whether it can come out. */
  ejectCards(volumeIds: string[]): Promise<Result<EjectResult[]>>;
  /** Mount a card the computer didn't open by itself (Linux without automount). */
  openCard(volumeId: string): Promise<Result<null>>;
  /** Give a card to another kid; nothing on it is moved or deleted (grown-ups only). */
  changeCardOwner(volumeId: string, profileId: string): Promise<Result<null>>;
  /** Push updates when cards come and go. Returns an unsubscribe function. */
  onCardsChanged(listener: (cards: CardView[]) => void): () => void;

  /** What the kid picked for the active card. */
  cardContents(): Promise<Result<CardContentsView>>;
  /** Ask the source whether any picks have changed; null if there is no card to check. */
  checkPicks(): Promise<Result<CardContentsView | null>>;
  /** Put an album, playlist or single song on the card (or take it off); files change at the next sync. */
  setSelection(input: SelectionInput): Promise<Result<CardContentsView>>;
  /** Things on the card Tune Loader didn't put there, grouped by folder (scans the card). */
  otherStuff(): Promise<Result<OtherStuffView[]>>;
  /** Mark an "other stuff" group to be taken off at the next load (or unmark it). */
  setOtherRemoval(id: string, on: boolean): Promise<Result<OtherStuffView[]>>;
  /** Load the card. Progress and the outcome arrive through onSyncEvent. */
  startSync(): Promise<Result<null>>;
  cancelSync(): Promise<Result<null>>;
  /** How the last load ended is on screen now. */
  sawLoad(): Promise<Result<null>>;
  onSyncEvent(listener: (event: SyncEvent) => void): () => void;

  /** Make or change one of the kid's own playlists on the server (PLAN Phase 4). */
  editPlaylist(edit: PlaylistEdit): Promise<Result<PlaylistEditResult>>;

  library(): Promise<Result<LibraryView>>;
  refreshLibrary(): Promise<Result<LibraryView>>;
  /** `fromCache`: as it was when last opened, because the source couldn't be reached. */
  albumTracks(albumId: string): Promise<Result<{ tracks: Track[]; fromCache: boolean }>>;
  playlistEntries(
    playlistId: string,
  ): Promise<Result<{ entries: PlaylistEntry[]; fromCache: boolean }>>;
  search(term: string): Promise<Result<SearchResults>>;
}

/** What taking a pick off frees, by itself, on top of what is coming off already. */
export interface PickSize {
  bytes: number;
  /** about: partly an estimate. up-to: less if something that is waiting has the same songs. */
  is: 'exact' | 'about' | 'up-to';
  /** How many of its songs stay when it goes, as another pick has them too. */
  shared: 'none' | 'some' | 'all';
}

/** One thing the kid picked for their card. */
export interface CardSelectionView {
  key: string;
  type: 'MusicAlbum' | 'Playlist' | 'Audio';
  id: string;
  name: string;
  /** A single song's album, if known. */
  albumId?: string;
  /** Songs from it already on the card. */
  filesOnCard: number;
  /**
   * add: picked, not loaded yet. finish: only partly loaded. update: changed since it was.
   * remove: taken off, files go at the next load.
   */
  pending: 'add' | 'finish' | 'update' | 'remove' | null;
  /** Songs it holds, when known. */
  songs?: number;
  /** It comes from music this kid doesn't use any more: no load can change it. */
  unused?: boolean;
  /** Missing if it isn't known. */
  size?: PickSize;
  /** Songs the last load couldn't copy. */
  failedSongs?: number;
  /** The kid's account can't see it any more; its songs stay until a grown-up decides. */
  unavailable: boolean;
}

export interface CardContentsView {
  cardId: string;
  volumeId: string;
  selections: CardSelectionView[];
  /** Bytes of Tune Loader files on the card. */
  ourBytes: number;
  /** Room for more picks, with everything waiting loaded and the safety margin kept back. */
  roomBytes: number;
  sizeBytes: number;
  pendingChanges: number;
  /**
   * What is waiting that a load might still do, worth asking about before the card comes out;
   * null if nothing is.
   */
  worthLoading: 'additions' | 'removals' | 'both' | null;
  lastSyncAt: string | null;
  /** Estimated bytes the next load adds. */
  pendingAddBytes: number;
  /** The last load stopped part-way (app closed or card pulled): offer to finish it. */
  interrupted: boolean;
}

export type PlaylistEdit =
  | { op: 'create'; name: string; trackIds: string[] }
  | { op: 'rename'; playlistId: string; name: string }
  | { op: 'delete'; playlistId: string }
  | { op: 'add'; playlistId: string; trackIds: string[] }
  | { op: 'remove'; playlistId: string; entryIds: string[] }
  | { op: 'move'; playlistId: string; entryId: string; newIndex: number };

export interface PlaylistEditResult {
  playlistId: string;
  /** The playlist after the edit; null once deleted. */
  entries: PlaylistEntry[] | null;
  /** For add/create: how many songs were new (songs already there are skipped). */
  added?: number;
}

/** A folder (or loose file) on the card that Tune Loader didn't write (PLAN Q12). */
export interface OtherStuffView {
  id: string;
  kind: 'folder' | 'file';
  path: string;
  name: string;
  album?: string;
  artist?: string;
  songs: number;
  files: number;
  bytes: number;
  /** Picked to come off at the next load. */
  removing: boolean;
}

export interface EjectResult {
  volumeId: string;
  /** Null once it is safe to take out. */
  error: AppError | null;
}

export interface SelectionInput {
  type: 'MusicAlbum' | 'Playlist' | 'Audio';
  id: string;
  name: string;
  /** A single song's album. */
  albumId?: string;
  on: boolean;
}

/** What a load is of. */
export type LoadKind = 'music' | 'books' | 'both';

export interface SyncProgressView {
  phase: 'preparing' | 'removing' | 'downloading' | 'copying' | 'checking' | 'finishing';
  filesDone: number;
  filesTotal: number;
  /** `book`: a chapter of an audiobook, not a song. */
  current?: { title: string; album: string; book?: boolean };
  /** Unset until there is a plan. */
  what?: LoadKind;
  /** How far along the whole load is, 0 to 1, once it knows what there is to do. */
  fraction?: number;
  /** While fetching: how much of this album has arrived. */
  fetchedBytes?: number;
}

/** A song a load couldn't get onto the card, and why if that is known. */
export interface FailedSong {
  title: string;
  album: string;
  code?: ErrorCode;
}

export type SyncOutcome =
  | {
      /** `card-bad`: the card didn't keep the songs in `failed`. */
      status: 'done' | 'card-full' | 'cancelled' | 'card-bad';
      added: number;
      removed: number;
      failed: FailedSong[];
      /** The new songs couldn't be read back from the card this time. */
      notChecked?: boolean;
      what?: LoadKind;
    }
  | {
      status: 'server-lost';
      added: number;
      removed: number;
      failed: never[];
      error: AppError;
      what?: LoadKind;
    }
  | { status: 'too-big'; shortByBytes: number; removed: number }
  | { status: 'card-lost' }
  | { status: 'card-failing' }
  | { status: 'error'; error: AppError; removed: number };

/** How the last load went, kept until Tune Loader is closed, for the Help section. */
export interface LastLoad {
  at: string;
  outcome: SyncOutcome;
  /** The card's ID, until a window has shown it: there may be none, or one that has crashed. */
  missedOn?: string;
}

export type SyncEvent =
  { type: 'progress'; progress: SyncProgressView } | { type: 'finished'; outcome: SyncOutcome };

/** Main → renderer push channels (not request/response). */
export const PushChannels = {
  cardsChanged: 'cards:changed',
  sync: 'sync:event',
  updateFound: 'app:update-found',
} as const;

type InvokeApi = Omit<TuneLoaderApi, 'onCardsChanged' | 'onSyncEvent' | 'onUpdateFound'>;

/** IPC channel names, one per request/response `TuneLoaderApi` method. */
export const IpcChannels = {
  ping: 'app:ping',
  appInfo: 'app:info',
  log: 'app:log',
  getState: 'setup:state',
  connectSource: 'setup:connect-source',
  removeSource: 'setup:remove-source',
  pickFolder: 'setup:pick-folder',
  startPlexSignIn: 'setup:plex-sign-in',
  pollPlexSignIn: 'setup:plex-sign-in-status',
  accountChoices: 'setup:account-choices',
  addKid: 'setup:add-kid',
  removeKid: 'setup:remove-kid',
  editKid: 'setup:edit-kid',
  setTheme: 'setup:theme',
  setOptions: 'setup:options',
  setKidBooks: 'setup:kid-books',
  signInKid: 'setup:sign-in-kid',
  setActiveProfile: 'setup:set-active-profile',
  parentStatus: 'parent:status',
  unlockParent: 'parent:unlock',
  lockParent: 'parent:lock',
  setParentPin: 'parent:set-pin',
  updateStatus: 'app:update-status',
  openUpdate: 'app:open-update',
  openLog: 'app:open-log',
  library: 'library:get',
  refreshLibrary: 'library:refresh',
  albumTracks: 'library:album-tracks',
  playlistEntries: 'library:playlist-entries',
  search: 'library:search',
  cards: 'cards:list',
  selectCard: 'cards:select',
  claimCard: 'cards:claim',
  restoreCard: 'cards:restore',
  startCardOver: 'cards:start-over',
  ejectCards: 'cards:eject',
  openCard: 'cards:open',
  changeCardOwner: 'cards:change-owner',
  cardContents: 'card:contents',
  checkPicks: 'card:check',
  setSelection: 'card:select-item',
  otherStuff: 'card:other-stuff',
  editPlaylist: 'library:edit-playlist',
  setOtherRemoval: 'card:other-removal',
  startSync: 'sync:start',
  cancelSync: 'sync:cancel',
  sawLoad: 'sync:saw',
} as const satisfies Record<keyof InvokeApi, string>;

export type IpcChannel = (typeof IpcChannels)[keyof typeof IpcChannels];

/**
 * Custom protocol for song previews streamed by main (PLAN Q22; token stays in main). The browser
 * remembers an address that failed and won't ask again: a new `attempt` makes it another one.
 */
export function previewUrl(track: Pick<Track, 'id' | 'previewFrom'>, attempt = 0): string {
  const { previewFrom: p } = track;
  // A media fragment: the browser starts and stops there by itself.
  const stretch = p ? `#t=${p.startS},${p.endS}` : '';
  const again = attempt ? `?try=${attempt}` : '';
  return `jfaudio://track/${encodeURIComponent(track.id)}${again}${stretch}`;
}

/** Custom protocol for cover art served by main (token never reaches the renderer). */
export function coverUrl(itemId: string, imageTag: string | undefined, size = 300): string {
  const q = new URLSearchParams({ size: String(size) });
  if (imageTag) q.set('tag', imageTag);
  return `jfimg://cover/${encodeURIComponent(itemId)}?${q.toString()}`;
}
