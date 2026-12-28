import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  BooksAccountInput,
  AccountChoices,
  AccountWarning,
  AppError,
  AppState,
  CardContentsView,
  CardProblem,
  CardView,
  EjectResult,
  ConnectSourceInput,
  EditKidInput,
  Options,
  OtherStuffView,
  ParentStatusView,
  PlaylistEdit,
  PlaylistEditResult,
  SelectionInput,
  LibraryView,
  NewKidInput,
  PlexSignInStatus,
  ProfileView,
  Result,
  SignInKidInput,
  SyncOutcome,
  SourceView,
} from '@shared/ipc';
import type { PlaylistEntry, SearchResults, Track } from '@shared/library';
import { HexColor } from '@shared/schemas/common';
import { selectionKey, type CardManifest } from '@shared/schemas/manifest';
import type { Theme } from '@shared/schemas/settings';
import type {
  AudiobookshelfAccount,
  KidAccount,
  KidProfile,
  MusicSource,
} from '@shared/schemas/settings';
import { CardListError, type CardStore, CardSwappedError } from '../cards/cardStore';
import type { DeviceWatcher } from '../devices/watcher';
import { ParentLockedError, type ParentLock } from './parentLock';
import {
  CardFullError,
  NotInScanError,
  SyncBusyError,
  type CheckedPick,
  type SyncController,
} from './syncController';
import type { MusicDrives } from '../devices/musicDrives';
import type { DeviceProvider, VolumeInfo } from '../devices/types';
import { EjectError } from '../devices/types';
import { isBookId } from '../audiobookshelf/book';
import { AbsSession, absSignIn, absStatus } from '../audiobookshelf/client';
import { AudiobookshelfSource } from '../audiobookshelf/source';
import type { AudioConverter } from '../convert/ffmpeg';
import { checkFolder, FolderIndex } from '../folder/index';
import { PlaylistStore } from '../folder/playlists';
import { FolderSource } from '../folder/source';
import { JellyfinServer, normalizeServerUrl } from '../jellyfin/client';
import type { CoverFinder, ImageEncoder } from '../library/coverFinder';
import type { FetchLike } from '../net/fetch';
import { PlexTv, type PlexServer } from '../plex/plexTv';
import { PlexSource } from '../plex/source';
import { PRESETS } from '../sync/presets';
import { sourceOf, type ContentSource } from '../sources/contentSource';
import { LibraryCache } from '../library/libraryCache';
import { NetError, toNetError } from '../net/errors';
import type { SecretStore } from '../storage/secretStore';
import type { SettingsStore } from '../storage/settingsStore';

/**
 * Main-process application state: the music sources, kid profiles and one browsing
 * session (ContentSource + LibraryCache) per signed-in kid (PLAN Q2). Everything the IPC
 * layer exposes goes through here, so it can be tested without Electron.
 */

export interface ServicesDeps {
  /** Switch the window (and its title bar) between light and dark. */
  applyTheme?: (theme: Theme) => void;
  /** Grown-ups PIN; absent in some tests (then nothing is locked). */
  parent?: ParentLock;
  settings: SettingsStore;
  secrets: SecretStore;
  fetch: FetchLike;
  cacheRoot: string;
  /** Where kids' playlists for folder sources live (kept, unlike the cache). */
  playlistRoot: string;
  /** Converts songs for sources that only hand out originals (Plex, folders). */
  converter: AudioConverter;
  encodeImage: ImageEncoder;
  /** Finds covers online for albums without one. */
  covers?: CoverFinder;
  pickFolder?: () => Promise<string | null>;
  openExternal?: (url: string) => Promise<void>;
  /** Show the log file to whoever asked. */
  openLog?: () => Promise<void>;
  deviceId: string;
  deviceName: string;
  appVersion: string;
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  /** Card detection; absent in tests that only exercise sources. */
  devices?: {
    watcher: DeviceWatcher;
    provider: DeviceProvider;
    cards: CardStore;
    music: MusicDrives;
  };
  sync?: SyncController;
}

interface Browsing {
  source: ContentSource;
  cache: LibraryCache;
}

interface Session extends Browsing {
  /** Audiobooks on top of the music. */
  books?: Browsing;
}

type SourceOf<K extends MusicSource['kind']> = Extract<MusicSource, { kind: K }>;

const tokenKey = (kind: KidAccount['kind'], profileId: string) => `${kind}-token:${profileId}`;
/** The grown-up's plex.tv sign-in: lists servers and Home users, never used to browse. */
const PLEX_ACCOUNT = 'plex-account';
/** Plex sign-in links stop working after a while. */
const PLEX_SIGN_IN_MS = 10 * 60 * 1000;

export function toAppError(err: unknown): AppError {
  if (err instanceof NetError) return { code: err.code, message: err.message };
  if (err && typeof err === 'object' && 'appError' in err)
    return (err as { appError: AppError }).appError;
  const net = toNetError(err);
  return net.code === 'bad-response'
    ? { code: 'internal', message: String((err as Error)?.message ?? err) }
    : { code: net.code, message: net.message };
}

function fail(code: AppError['code'], message: string): never {
  throw Object.assign(new Error(message), { appError: { code, message } });
}

/** Turn down an account another kid has, saying who. */
function failTaken(kid: KidProfile): never {
  const message = 'Another kid already uses that account';
  throw Object.assign(new Error(message), {
    appError: { code: 'account-taken', message, kid: kid.name } satisfies AppError,
  });
}

function failLocked(err: unknown): never {
  if (err instanceof ParentLockedError) fail('parent-locked', err.message);
  throw err;
}

export async function asResult<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: toAppError(err) };
  }
}

/** An account as the server knows it, whatever it is called. */
type AccountId = Pick<KidAccount, 'kind' | 'sourceId' | 'userId'>;
const hasAccount = ({ account: a }: KidProfile, x: AccountId) =>
  a?.kind === x.kind && a.sourceId === x.sourceId && a.userId === x.userId;

const uses = (p: KidProfile, sourceId: string) =>
  p.account?.sourceId === sourceId || p.books?.sourceId === sourceId;

const sourceView = (s: MusicSource): SourceView => ({
  id: s.id,
  kind: s.kind,
  name: s.name,
  location: s.kind === 'folder' ? s.path : s.url,
  version: s.kind === 'folder' ? undefined : s.version,
});

/** Other folders are another library: what was saved for the old ones is not shown again. */
const folderViewer = (profileId: string, folders: string[]) =>
  folders.length
    ? `${profileId}-${createHash('sha256').update(JSON.stringify(folders.toSorted())).digest('hex').slice(0, 12)}`
    : profileId;

export class AppServices {
  private sessions = new Map<string, Session>();
  private activeProfileId: string | null = null;
  private activeCardVolumeId: string | null = null;
  private resuming = false;
  private readonly indexes = new Map<string, FolderIndex>();
  private plexSignIn: { id: number; startedAt: number } | null = null;
  /** Kids whose server has stopped accepting their sign-in. */
  private readonly expired = new Set<string>();
  /** Whose load is running, or ran last. */
  private loading: string | null = null;

  constructor(private readonly deps: ServicesDeps) {
    if (deps.sync) deps.sync.inUse = (s) => this.kidUses(s.serverId);
    deps.sync?.onFinished((outcome) => this.noteExpired(outcome));
    // The cached card list may still show the card that just failed: look again first.
    deps.sync?.onLost(() => {
      const watcher = this.deps.devices?.watcher;
      if (watcher)
        void watcher.poll().then(
          (cards) => this.tryResume(cards),
          () => undefined,
        );
    });
  }

  /** A load is often the first to find that a sign-in has run out. */
  private noteExpired(outcome: SyncOutcome): void {
    const error = outcome.status === 'server-lost' || outcome.status === 'error' ? outcome : null;
    if (error?.error.code !== 'unauthorized' || !this.loading) return;
    const kid = this.deps.settings.get().profiles.find((p) => p.id === this.loading);
    // With audiobooks too it could be either sign-in: the next refresh says which.
    if (kid && !kid.books) this.expired.add(kid.id);
  }

  /** Whether the active kid's music or audiobooks still come from this source. */
  private kidUses(sourceId: string): boolean {
    const kid = this.deps.settings.get().profiles.find((p) => p.id === this.activeProfileId);
    return !kid || [kid.account?.sourceId, kid.books?.sourceId].includes(sourceId);
  }

  private jellyfin(url: string): JellyfinServer {
    return new JellyfinServer({
      serverUrl: url,
      fetch: this.deps.fetch,
      deviceId: this.deps.deviceId,
      deviceName: this.deps.deviceName,
      appVersion: this.deps.appVersion,
    });
  }

  private get plexClient() {
    return { clientId: this.deps.deviceId, appVersion: this.deps.appVersion };
  }

  private plexTv(): PlexTv {
    return new PlexTv(this.deps.fetch, this.plexClient);
  }

  private sourceConfig(id: string): MusicSource {
    const found = this.deps.settings.get().sources.find((x) => x.id === id);
    if (!found) fail('no-server', 'That music source is not set up');
    return found;
  }

  private folderIndex(config: SourceOf<'folder'>): FolderIndex {
    const existing = this.indexes.get(config.id);
    if (existing?.root === config.path) return existing;
    const index = new FolderIndex(
      config.path,
      join(this.deps.cacheRoot, config.id, 'index.json'),
      (level, message) => this.deps.log?.(level, message),
    );
    this.indexes.set(config.id, index);
    return index;
  }

  state(): AppState {
    const s = this.deps.settings.get();
    return {
      sources: s.sources.map(sourceView),
      profiles: s.profiles.map((p) => this.profileView(p.id)!),
      activeProfileId: this.activeProfileId,
      activeCardVolumeId: this.activeCardVolumeId,
      sync: this.deps.sync?.status() ?? { running: false, progress: null, waitingFor: null },
      theme: s.ui.theme,
      options: {
        player: s.player.preset,
        bitrate: s.player.bitrate,
        previewVolume: s.preview.volumeCap,
        previewSeconds: s.preview.clipSeconds,
        maxCardBytes: s.drives.maxEligibleBytes,
      },
      lastLoad: this.deps.sync?.lastLoad() ?? null,
      settingsLost: this.deps.settings.lost || undefined,
    };
  }

  private hasToken(p: KidProfile, kind: KidAccount['kind']): boolean {
    return this.deps.secrets.get(tokenKey(kind, p.id)) !== null;
  }

  private signedIn(p: KidProfile): boolean {
    if (!p.account) return false;
    return p.account.kind === 'folder' || this.hasToken(p, p.account.kind);
  }

  private profileView(profileId: string): ProfileView | null {
    const p = this.deps.settings.get().profiles.find((x) => x.id === profileId);
    if (!p) return null;
    const { account } = p;
    return {
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      color: p.color,
      sourceId: account?.sourceId,
      accountName:
        account?.kind === 'folder' ? account.folders.join(', ') || undefined : account?.userName,
      signedIn: this.signedIn(p),
      folders: account?.kind === 'folder' ? account.folders : undefined,
      expired: this.expired.has(p.id) || undefined,
      books: p.books && {
        sourceId: p.books.sourceId,
        accountName: p.books.userName,
        signedIn: this.hasToken(p, 'audiobookshelf'),
      },
    };
  }

  // ---- Grown-ups PIN ----

  parentStatus(): ParentStatusView {
    return this.deps.parent?.status() ?? { pinSet: false, unlocked: true, lockedForMs: 0 };
  }

  async unlockParent(pin: string): Promise<ParentStatusView> {
    return this.deps.parent ? this.deps.parent.unlock(pin) : this.parentStatus();
  }

  async lockParent(): Promise<null> {
    this.deps.parent?.lock();
    return null;
  }

  async setParentPin(pin: string | null): Promise<ParentStatusView> {
    if (!this.deps.parent) fail('internal', 'No PIN support');
    await this.deps.parent.setPin(pin).catch(failLocked);
    return this.parentStatus();
  }

  /** Grown-up actions need the PIN (when one is set). */
  private grownUp(): void {
    try {
      this.deps.parent?.require();
    } catch (err) {
      failLocked(err);
    }
  }

  // ---- Music sources (docs/SOURCES.md) ----

  /** Check a source works and save it. One with the same ID is updated, keeping its kids. */
  async connectSource(input: ConnectSourceInput): Promise<SourceView> {
    this.grownUp();
    const config = await this.checkSource(input);
    if (config.kind === 'folder') await this.refuseIfLoading(config.path);
    await this.deps.settings.update((s) => {
      const i = s.sources.findIndex((x) => x.id === config.id);
      if (i >= 0) s.sources[i] = config;
      else s.sources.push(config);
    });
    this.dropSessions(config.id);
    // A card with the new folder on it is no longer a card.
    await this.deps.devices?.watcher.pollAfresh();
    this.deps.log?.('info', `Connected ${config.kind} source ${config.id}`);
    return sourceView(config);
  }

  private async refuseIfLoading(path: string): Promise<void> {
    const { devices, sync } = this.deps;
    for (const { volumeId } of this.cards()) {
      const volume = devices?.watcher.volume(volumeId);
      if (volume && sync?.isRunning(volumeId) && (await devices!.music.holds(path, volume)))
        fail('card-busy', 'That folder is on the card being loaded');
    }
  }

  private async checkSource(input: ConnectSourceInput): Promise<MusicSource> {
    switch (input.kind) {
      case 'jellyfin': {
        let url: string;
        try {
          url = normalizeServerUrl(input.url);
        } catch {
          fail('invalid-input', 'That does not look like a web address');
        }
        return { kind: 'jellyfin', url, ...(await this.jellyfin(url).publicInfo()) };
      }
      case 'plex': {
        const server = (await this.plexServers()).find((x) => x.id === input.serverId);
        if (!server) fail('not-found', 'That Plex server is not on this account');
        const { url, version } = await this.plexTv().reach(server);
        return { kind: 'plex', id: server.id, name: server.name, url, version };
      }
      case 'audiobookshelf':
        return this.checkAudiobookshelf(input);
      case 'folder': {
        const path = await checkFolder(input.path, homedir());
        const { sources } = this.deps.settings.get();
        const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
        if (input.sourceId) {
          const old = sources.find((x) => x.id === input.sourceId && x.kind === 'folder');
          if (!old) fail('no-server', 'That music folder is not set up');
          return { kind: 'folder', id: old.id, name, path };
        }
        const same = sources.find((x) => x.kind === 'folder' && x.path === path);
        return { kind: 'folder', id: same?.id ?? this.newFolderId(path, sources), name, path };
      }
    }
  }

  private async checkAudiobookshelf(
    input: Extract<ConnectSourceInput, { kind: 'audiobookshelf' }>,
  ): Promise<MusicSource> {
    let url: string;
    try {
      url = normalizeServerUrl(input.url);
    } catch {
      fail('invalid-input', 'That does not look like a web address');
    }
    const { version } = await absStatus(this.deps.fetch, url);
    const old = this.deps.settings
      .get()
      .sources.find(
        (x) => x.kind === 'audiobookshelf' && (x.id === input.sourceId || x.url === url),
      );
    if (input.sourceId && !old) fail('no-server', 'That server is not set up');
    const hash = createHash('sha256').update(url).digest('hex').slice(0, 16);
    const id = old?.id ?? `abs-${hash}`;
    return { kind: 'audiobookshelf', id, name: 'Audiobookshelf', url, version };
  }

  /** From the path, so re-adding a forgotten folder still matches what is on the kids' cards. */
  private newFolderId(path: string, sources: MusicSource[]): string {
    const hash = createHash('sha256').update(path.normalize('NFC')).digest('hex').slice(0, 16);
    const id = `folder-${hash}`;
    return sources.some((x) => x.id === id) ? `folder-${randomUUID()}` : id;
  }

  async removeSource(sourceId: string): Promise<null> {
    this.grownUp();
    const config = this.sourceConfig(sourceId);
    if (this.deps.settings.get().profiles.some((p) => uses(p, sourceId)))
      fail('source-in-use', 'A kid still uses this source');
    const next = await this.deps.settings.update((s) => {
      s.sources = s.sources.filter((x) => x.id !== sourceId);
    });
    this.indexes.delete(sourceId);
    if (config.kind === 'plex' && !next.sources.some((x) => x.kind === 'plex'))
      await this.deps.secrets.delete(PLEX_ACCOUNT);
    return null;
  }

  private dropSessions(sourceId: string): void {
    for (const p of this.deps.settings.get().profiles)
      if (uses(p, sourceId)) this.sessions.delete(p.id);
  }

  async pickFolder(): Promise<string | null> {
    this.grownUp();
    return (await this.deps.pickFolder?.()) ?? null;
  }

  async startPlexSignIn(): Promise<null> {
    this.grownUp();
    const { id, url } = await this.plexTv().startPin();
    this.plexSignIn = { id, startedAt: Date.now() };
    await this.deps.openExternal?.(url);
    return null;
  }

  async pollPlexSignIn(): Promise<PlexSignInStatus> {
    this.grownUp();
    if (this.plexSignIn) {
      if (Date.now() - this.plexSignIn.startedAt > PLEX_SIGN_IN_MS) {
        this.plexSignIn = null;
        return { status: 'expired' };
      }
      const token = await this.plexTv().pinToken(this.plexSignIn.id);
      if (!token) return { status: 'waiting' };
      await this.deps.secrets.set(PLEX_ACCOUNT, token);
      this.plexSignIn = null;
    }
    if (!this.deps.secrets.get(PLEX_ACCOUNT)) return { status: 'expired' };
    const servers = await this.plexServers();
    return { status: 'ready', servers: servers.map(({ id, name }) => ({ id, name })) };
  }

  private plexAccount(): string {
    const token = this.deps.secrets.get(PLEX_ACCOUNT);
    if (!token) fail('unauthorized', 'Sign in to Plex first');
    return token;
  }

  private plexServers(token = this.plexAccount()): Promise<PlexServer[]> {
    return this.plexTv().servers(token);
  }

  /** What a new kid can be on this source: a Plex Home user, or some of the folders. */
  async accountChoices(sourceId: string): Promise<AccountChoices> {
    this.grownUp();
    const config = this.sourceConfig(sourceId);
    return {
      plexUsers: config.kind === 'plex' ? await this.plexTv().homeUsers(this.plexAccount()) : [],
      folders: config.kind === 'folder' ? await this.folderIndex(config).topFolders() : [],
    };
  }

  // ---- Kids ----

  /** Check a kid's account on its source and create their profile (PLAN Q2). */
  async addKid(input: NewKidInput): Promise<{ profile: ProfileView; warnings: AccountWarning[] }> {
    this.grownUp();
    const name = input.name.trim();
    if (!name || name.length > 40) fail('invalid-input', 'Name must be 1 to 40 characters');
    if (!HexColor.safeParse(input.color).success) fail('invalid-input', 'Pick a color');

    this.refuseTaken(input.account);
    const { account, token, warnings } = await this.checkAccount(name, input.account);
    const [other] = this.kidsOn(account);
    if (other && account.kind === 'jellyfin') {
      // Theirs under a name we didn't know. Signing in has just ended their sign-in: pass it on.
      await this.keepSignIn(account, token!);
      failTaken(other);
    }
    // Plex lets two kids be the same person, but it is easily picked by mistake.
    if (other && account.kind === 'plex') warnings.push({ code: 'shared-account' });
    const id = `p-${randomUUID()}`;
    if (token) await this.deps.secrets.set(tokenKey(account.kind, id), token);
    await this.deps.settings.update((s) => {
      s.profiles.push({ id, name, avatar: input.avatar, color: input.color, account });
    });
    this.deps.log?.('info', `Added kid profile ${id} on ${account.kind} source`);
    // A card may be theirs from before.
    await this.deps.devices?.watcher.pollAfresh();
    // Read a folder's tags now, while the grown-up finishes, so the kid waits less.
    if (account.kind === 'folder')
      void this.session(id)
        .cache.refresh()
        .catch((err: unknown) => this.deps.log?.('warn', `first folder scan: ${String(err)}`));
    return { profile: this.profileView(id)!, warnings };
  }

  private kidsOn(account: AccountId): KidProfile[] {
    return this.deps.settings.get().profiles.filter((p) => hasAccount(p, account));
  }

  /**
   * Jellyfin keeps one sign-in per account and computer: a second kid on it would sign the first
   * one out. So a name that is taken is turned down before the server hears it.
   */
  private refuseTaken(input: NewKidInput['account']): void {
    if (input.kind !== 'jellyfin') return;
    const typed = input.userName.trim().toLowerCase();
    const other = this.deps.settings
      .get()
      .profiles.find(
        ({ account: a }) =>
          a?.kind === 'jellyfin' &&
          a.sourceId === input.sourceId &&
          a.userName.toLowerCase() === typed,
      );
    if (other) failTaken(other);
  }

  /** A new Jellyfin sign-in ended the one before, so it is for every kid on that account. */
  private async keepSignIn(account: KidAccount, token: string): Promise<void> {
    const ids = this.kidsOn(account).map((p) => p.id);
    for (const id of ids) await this.deps.secrets.set(tokenKey(account.kind, id), token);
    await this.deps.settings.update((s) => {
      s.profiles = s.profiles.map((p) => (ids.includes(p.id) ? { ...p, account } : p));
    });
    for (const id of ids) {
      this.sessions.delete(id);
      this.expired.delete(id);
    }
  }

  private async checkAccount(
    kidName: string,
    input: NewKidInput['account'],
  ): Promise<{ account: KidAccount; token?: string; warnings: AccountWarning[] }> {
    const config = this.sourceConfig(input.sourceId);
    const sourceId = config.id;
    const warnings: AccountWarning[] = [];
    if (config.kind !== 'jellyfin' && !(await this.deps.converter.available()))
      warnings.push({ code: 'no-converter' });

    if (input.kind === 'jellyfin' && config.kind === 'jellyfin') {
      const server = this.jellyfin(config.url);
      const user = await server.signInWithPassword(input.userName.trim(), input.password);
      const policy = await server.forUser(sourceId, user).policy();
      if (policy.isAdministrator) warnings.push({ code: 'is-admin' });
      if (!policy.canDownload) warnings.push({ code: 'no-download' });
      if (!policy.canTranscodeAudio) warnings.push({ code: 'no-transcode' });
      const { userId, userName } = user;
      return {
        account: { kind: 'jellyfin', sourceId, userId, userName },
        token: user.accessToken,
        warnings,
      };
    }
    if (input.kind === 'plex' && config.kind === 'plex') {
      const tv = this.plexTv();
      const user = (await tv.homeUsers(this.plexAccount())).find((u) => u.id === input.userId);
      if (!user) fail('not-found', 'That person is not in this Plex Home');
      const kidToken = await tv.switchTo(this.plexAccount(), user.id, input.pin);
      // The switch token only works at plex.tv; the server has its own token for each user.
      const token = (await this.plexServers(kidToken)).find((x) => x.id === sourceId)?.accessToken;
      if (!token) fail('forbidden', 'That person has no access to this Plex server');
      if (user.isAdmin) warnings.push({ code: 'is-admin' });
      if (!(await this.plexSource(config, token).canDownload()))
        warnings.push({ code: 'no-download' });
      return {
        account: { kind: 'plex', sourceId, userId: user.id, userName: user.name },
        token,
        warnings,
      };
    }
    if (input.kind === 'audiobookshelf' && config.kind === 'audiobookshelf')
      return this.checkBooksAccount(config, input, warnings);
    if (input.kind === 'folder' && config.kind === 'folder') {
      const known = await this.folderIndex(config).topFolders();
      if (input.folders.some((f) => !known.includes(f)))
        fail('invalid-input', 'One of those folders is not there any more');
      const userId = this.newFolderUser(sourceId, kidName);
      return {
        account: { kind: 'folder', sourceId, userId, folders: input.folders },
        warnings,
      };
    }
    return fail('invalid-input', 'That account is for another kind of source');
  }

  /**
   * A folder kid's account ID, made from their first name. Their playlists and cards go by it, so
   * it is never one another kid on this folder has.
   */
  private newFolderUser(sourceId: string, kidName: string): string {
    const taken = new Set(
      this.deps.settings
        .get()
        .profiles.flatMap(({ account: a }) =>
          a?.kind === 'folder' && a.sourceId === sourceId ? [a.userId] : [],
        ),
    );
    const name = kidName.normalize('NFC').toLowerCase();
    let id = name;
    for (let n = 2; taken.has(id); n++) id = `${name}-${n}`;
    return id;
  }

  private async checkBooksAccount(
    config: SourceOf<'audiobookshelf'>,
    input: { userName: string; password: string },
    warnings: AccountWarning[],
  ): Promise<{ account: AudiobookshelfAccount; token: string; warnings: AccountWarning[] }> {
    const name = input.userName.trim();
    const user = await absSignIn(this.deps.fetch, config.url, name, input.password);
    if (user.isAdmin) warnings.push({ code: 'is-admin' });
    if (!user.canDownload) warnings.push({ code: 'no-download' });
    const { userId, userName } = user;
    return {
      account: { kind: 'audiobookshelf', sourceId: config.id, userId, userName },
      token: user.refreshToken,
      warnings,
    };
  }

  /**
   * A new sign-in for a Jellyfin or Plex kid. Only ever for the account they already have:
   * another one would mean other music and playlists on the same cards. Audiobookshelf kids
   * sign in again with `setKidBooks`.
   */
  async signInKid(
    profileId: string,
    input: SignInKidInput,
  ): Promise<{ profile: ProfileView; warnings: AccountWarning[] }> {
    this.grownUp();
    const profiles = this.deps.settings.get().profiles;
    const kid = profiles.find((p) => p.id === profileId);
    if (!kid) fail('no-profile', 'Unknown profile');
    const { account: old } = kid;
    if (!old || old.kind !== input.kind || (old.kind !== 'jellyfin' && old.kind !== 'plex'))
      fail('invalid-input', 'This kid does not sign in that way');
    // Kids set up by an older version may share a Jellyfin account.
    const affected = old.kind === 'jellyfin' ? this.kidsOn(old).map((p) => p.id) : [profileId];
    if (affected.includes(this.loading ?? '') && this.deps.sync?.status().running)
      fail('card-busy', 'Still loading music for this kid');
    const otherAccount = () => fail('wrong-account', 'That is a different account');

    let request: NewKidInput['account'];
    if (input.kind === 'jellyfin') {
      // Signing in ends this computer's earlier sign-in of that account, so another kid's name
      // is turned down before the server hears it.
      const typed = input.userName.trim().toLowerCase();
      const another = profiles.some(
        ({ account: a }) =>
          a?.kind === 'jellyfin' &&
          a.sourceId === old.sourceId &&
          a.userId !== old.userId &&
          a.userName.toLowerCase() === typed,
      );
      if (another) otherAccount();
      request = { ...input, sourceId: old.sourceId };
    } else {
      // The grown-up's own sign-in looks up who's who: say so if that is what ran out.
      await this.plexTv()
        .homeUsers(this.plexAccount())
        .catch((err: unknown) => {
          if (toAppError(err).code !== 'unauthorized') throw err;
          fail('plex-signed-out', 'The Plex sign-in has run out');
        });
      request = { kind: 'plex', sourceId: old.sourceId, userId: old.userId, pin: input.pin };
    }

    const { account, token, warnings } = await this.checkAccount(kid.name, request);
    if (account.kind !== old.kind || account.userId !== old.userId) {
      // Perhaps another kid's, under a name we didn't know: then this has just signed them out.
      if (account.kind === 'jellyfin') await this.keepSignIn(account, token!);
      otherAccount();
    }
    if (!this.profileView(profileId)) fail('no-profile', 'Unknown profile');
    if (account.kind === 'jellyfin') await this.keepSignIn(account, token!);
    else {
      await this.deps.secrets.set(tokenKey(old.kind, profileId), token!);
      await this.deps.settings.update((s) => {
        s.profiles = s.profiles.map((p) => (p.id === profileId ? { ...p, account } : p));
      });
      this.sessions.delete(profileId);
      this.expired.delete(profileId);
    }
    this.deps.log?.('info', `Signed kid profile ${profileId} in again`);
    return { profile: this.profileView(profileId)!, warnings };
  }

  /** Give a kid audiobooks as well as music, sign them in again, or (null) take them away. */
  async setKidBooks(
    profileId: string,
    input: BooksAccountInput | null,
  ): Promise<{ profile: ProfileView; warnings: AccountWarning[] }> {
    this.grownUp();
    const kid = this.deps.settings.get().profiles.find((p) => p.id === profileId);
    if (!kid) fail('no-profile', 'Unknown profile');
    if (kid.account?.kind === 'audiobookshelf' && input?.sourceId !== kid.account.sourceId)
      fail('invalid-input', 'This kid already uses Audiobookshelf');
    let account: AudiobookshelfAccount | undefined;
    let warnings: AccountWarning[] = [];
    const key = tokenKey('audiobookshelf', profileId);
    if (input) {
      const checked = await this.checkAccount(kid.name, { kind: 'audiobookshelf', ...input });
      account = checked.account as AudiobookshelfAccount;
      warnings = checked.warnings;
      await this.deps.secrets.set(key, checked.token!);
    } else await this.deps.secrets.delete(key);
    await this.deps.settings.update((s) => {
      s.profiles = s.profiles.map((p) => {
        if (p.id !== profileId) return p;
        return p.account?.kind === 'audiobookshelf' ? { ...p, account } : { ...p, books: account };
      });
    });
    this.sessions.delete(profileId);
    // For a kid who only has audiobooks, this is their one sign-in.
    if (input) this.expired.delete(profileId);
    return { profile: this.profileView(profileId)!, warnings };
  }

  async openLog(): Promise<null> {
    this.grownUp();
    await this.deps.openLog?.();
    return null;
  }

  async setTheme(theme: Theme): Promise<null> {
    this.grownUp();
    await this.deps.settings.update((s) => {
      s.ui.theme = theme;
    });
    this.deps.applyTheme?.(theme);
    return null;
  }

  async setOptions(changes: Partial<Options>): Promise<null> {
    this.grownUp();
    const { player, bitrate, previewVolume, previewSeconds, maxCardBytes } = changes;
    if (player !== undefined && !PRESETS[player]) fail('invalid-input', 'Unknown player');
    // It decides which drives are cards, and one of them is being written to.
    if (maxCardBytes !== undefined && this.deps.sync?.isRunning())
      fail('card-busy', 'Still loading music onto a card');
    await this.deps.settings.update((s) => {
      s.player.preset = player ?? s.player.preset;
      s.player.bitrate = bitrate ?? s.player.bitrate;
      s.preview.volumeCap = previewVolume ?? s.preview.volumeCap;
      if (previewSeconds !== undefined) s.preview.clipSeconds = previewSeconds;
      s.drives.maxEligibleBytes = maxCardBytes ?? s.drives.maxEligibleBytes;
    });
    if (maxCardBytes !== undefined) await this.deps.devices?.watcher.pollAfresh();
    return null;
  }

  /** Change how a kid looks here, or which folders they see. Their account stays theirs. */
  async editKid(profileId: string, input: EditKidInput): Promise<ProfileView> {
    this.grownUp();
    const name = input.name.trim();
    if (!name || name.length > 40) fail('invalid-input', 'Name must be 1 to 40 characters');
    if (!HexColor.safeParse(input.color).success) fail('invalid-input', 'Pick a color');
    const kid = this.deps.settings.get().profiles.find((p) => p.id === profileId);
    if (!kid) fail('no-profile', 'Unknown profile');
    let { account } = kid;
    let foldersChanged = false;
    if (input.folders) {
      if (account?.kind !== 'folder') fail('invalid-input', 'Only folder kids choose folders');
      const held = account.folders;
      const config = this.sourceConfig(account.sourceId) as SourceOf<'folder'>;
      // One they have already may be missing just now.
      const known = await this.folderIndex(config).topFolders();
      if (input.folders.some((f) => !known.includes(f) && !held.includes(f)))
        fail('invalid-input', 'One of those folders is not there any more');
      foldersChanged =
        JSON.stringify([...held].sort()) !== JSON.stringify(input.folders.toSorted());
      // The name they were added with stays as their ID: playlists and cards go by it.
      account = { ...account, folders: input.folders };
    }
    await this.deps.settings.update((s) => {
      s.profiles = s.profiles.map((p) =>
        p.id === profileId ? { ...p, name, avatar: input.avatar, color: input.color, account } : p,
      );
    });
    if (foldersChanged) this.sessions.delete(profileId);
    for (const card of this.cards()) if (!card.problems.length) await this.showOwner(card);
    return this.profileView(profileId)!;
  }

  /**
   * A card says who it belongs to, for the screen: keep that as this computer has the kid. Only
   * under our own profile ID: two computers writing each other's would never stop, and the first
   * could lose track of the card.
   */
  private async showOwner(card: CardView): Promise<void> {
    const { owner, volumeId } = card;
    const kid = this.deps.settings.get().profiles.find((p) => p.id === owner?.profileId);
    if (!owner || !kid || !this.deps.sync) return;
    const { name, avatar, color } = kid;
    if (owner.name === name && owner.avatar === avatar && owner.color === color) return;
    try {
      const look = { profileId: kid.id, name, avatar, color };
      await this.deps.sync.showOwner(card, look, this.guard(volumeId));
      await this.deps.devices?.watcher.pollAfresh();
    } catch (err) {
      // Loading, pulled out or full: the next time it is opened will do.
      this.deps.log?.('info', `Card owner not updated: ${String(err)}`);
    }
  }

  async removeKid(profileId: string): Promise<null> {
    this.grownUp();
    if (this.deps.sync?.status().running) fail('card-busy', 'Still loading music onto a card');
    for (const kind of ['jellyfin', 'plex', 'audiobookshelf'] as const)
      if (this.deps.secrets.get(tokenKey(kind, profileId)) !== null)
        await this.deps.secrets.delete(tokenKey(kind, profileId));
    await this.deps.settings.update((s) => {
      s.profiles = s.profiles.filter((p) => p.id !== profileId);
    });
    this.sessions.delete(profileId);
    this.expired.delete(profileId);
    if (this.activeProfileId === profileId) {
      this.activeProfileId = null;
      this.activeCardVolumeId = null;
    }
    // Their cards aren't theirs any more.
    await this.deps.devices?.watcher.pollAfresh();
    return null;
  }

  async setActiveProfile(profileId: string): Promise<null> {
    this.session(profileId);
    this.activeProfileId = profileId;
    this.activeCardVolumeId = null; // browse-only
    return null;
  }

  // ---- Cards (PLAN §3.4, §4.2) ----

  /**
   * Which local profile owns a card: same profile ID, else the same account. Kids may share one:
   * then the one with the name on the card.
   */
  matchProfile(owner: CardManifest['owner']): string | null {
    const profiles = this.deps.settings.get().profiles;
    const own = profiles.find((p) => p.id === owner.profileId);
    if (own) return own.id;
    if (!owner.account) return null;
    const { source: kind, serverId: sourceId, userId } = owner.account;
    const same = profiles.filter((p) => hasAccount(p, { kind, sourceId, userId }));
    return (same.find((p) => p.name === owner.name) ?? same[0])?.id ?? null;
  }

  private devices() {
    if (!this.deps.devices) fail('internal', 'Card detection is not available');
    return this.deps.devices;
  }

  cards(): CardView[] {
    return this.deps.devices?.watcher.cards() ?? [];
  }

  /** `allow`: problems that are what the caller is here to fix. */
  private usableCard(
    volumeId: string,
    allow: CardProblem[] = [],
  ): { card: CardView; mount: string } {
    const card = this.cards().find((c) => c.volumeId === volumeId);
    if (!card) fail('not-found', 'That card is not inserted any more');
    if (card.problems.some((p) => p === 'holds-music' || p === 'music-unknown'))
      fail('card-protected', 'That drive holds your music library');
    if (card.problems.some((p) => !allow.includes(p)))
      fail('invalid-input', `This card can't be used: ${card.problems.join(', ')}`);
    return { card, mount: card.mountPoint };
  }

  /**
   * Look again before anything that can change a card: the drive may hold the family's music.
   * `seen` stands in for a card pulled mid-load, so that still ends as a lost card.
   */
  private async writable(volumeId: string, seen?: VolumeInfo): Promise<void> {
    const { watcher, music } = this.devices();
    const volume = watcher.volume(volumeId) ?? seen;
    if (!volume) fail('not-found', 'That card is not inserted any more');
    if ((await music.fresh(volume, watcher.allVolumes())) === 'no') return;
    void watcher.pollAfresh();
    fail('card-protected', 'That drive holds your music library');
  }

  private guard(volumeId: string): () => Promise<void> {
    const seen = this.devices().watcher.volume(volumeId);
    return () => this.writable(volumeId, seen);
  }

  /** Called by main whenever the watcher reports a change. */
  onCardsChanged(cards: CardView[]): void {
    const active = this.activeCardVolumeId;
    const card = cards.find((c) => c.volumeId === active);
    // A load on a card that can't be used any more is stopped by its own guard.
    if (active && (!card || (card.problems.length && !this.deps.sync?.isRunning(active)))) {
      this.deps.log?.('info', card ? 'Active card cannot be used' : 'Active card was removed');
      this.activeCardVolumeId = null;
      this.activeProfileId = null;
    }
    this.tryResume(cards);
  }

  /** A card pulled out mid-load is back: pick up where it stopped (PLAN §5.6). */
  private tryResume(cards: CardView[]): void {
    const sync = this.deps.sync;
    const cardId = sync?.waitingFor();
    if (!sync || !cardId || sync.isRunning() || this.resuming) return;
    const card = cards.find((c) => c.cardId === cardId && c.localProfileId && !c.problems.length);
    if (!card) return;
    this.deps.log?.('info', `Card ${card.volumeId} is back: resuming the sync`);
    this.resuming = true;
    void (async () => {
      await this.selectCard(card.volumeId);
      await this.startSync();
    })()
      .catch((err) => {
        sync.forgetLost();
        this.deps.log?.('warn', `Could not resume the sync: ${String(err)}`);
      })
      .finally(() => {
        this.resuming = false;
      });
  }

  async selectCard(volumeId: string): Promise<null> {
    const { card } = this.usableCard(volumeId);
    if (!card.cardId) fail('invalid-input', 'This card needs an owner first');
    if (!card.localProfileId)
      fail('no-profile', 'This card belongs to a kid who is not set up on this computer');
    this.session(card.localProfileId);
    const waiting = this.deps.sync?.waitingFor();
    if (waiting && waiting !== card.cardId) this.deps.sync?.forgetLost();
    this.activeProfileId = card.localProfileId;
    this.activeCardVolumeId = volumeId;
    await this.showOwner(card);
    return null;
  }

  /** Who a new list would be for, and how it is laid out. */
  private newList(profileId: string) {
    const settings = this.deps.settings.get();
    const profile = settings.profiles.find((p) => p.id === profileId);
    if (!profile) fail('no-profile', 'Unknown profile');
    const { account } = profile;
    if (!account) fail('unauthorized', 'This kid needs to sign in again');
    const config = this.sourceConfig(account.sourceId);
    return [
      {
        profileId: profile.id,
        name: profile.name,
        avatar: profile.avatar,
        color: profile.color,
        account: { source: account.kind, serverId: config.id, userId: account.userId },
      },
      { source: config.kind, id: config.id, name: config.name },
      { preset: settings.player.preset, musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    ] as const;
  }

  async claimCard(volumeId: string, profileId: string): Promise<CardView> {
    const { card, mount } = this.usableCard(volumeId);
    if (card.cardId) fail('invalid-input', 'This card already belongs to someone');
    const list = this.newList(profileId);
    await this.writable(volumeId);
    const { watcher, cards } = this.devices();
    const volume = watcher.volume(volumeId);
    if (!volume) fail('not-found', 'That card is not inserted any more');
    await cards.claim(mount, volume, ...list).catch(this.listRefused);
    this.deps.log?.('info', `Card ${volumeId} claimed for profile ${profileId}`);
    const updated = (await watcher.poll()).find((c) => c.volumeId === volumeId);
    if (!updated?.cardId) fail('internal', 'Claimed the card but could not read it back');
    await this.selectCard(volumeId);
    return updated;
  }

  /**
   * Everything about to write a new list onto a card that has none we can use. The drive must
   * not hold the family's music, whatever it looks like otherwise.
   */
  private async listless(volumeId: string) {
    const { card, mount } = this.usableCard(volumeId, ['damaged-list']);
    if (card.cardId) fail('invalid-input', 'This card already belongs to someone');
    if (this.deps.sync?.isRunning(volumeId))
      fail('card-busy', 'Still loading music onto this card');
    await this.writable(volumeId);
    const { watcher, cards } = this.devices();
    const volume = watcher.volume(volumeId);
    if (!volume) fail('not-found', 'That card is not inserted any more');
    return { mount, volume, watcher, cards };
  }

  /** The card's list could not be written: show the card as it is now. */
  private listRefused = async (err: unknown): Promise<never> => {
    if (!(err instanceof CardListError)) throw err;
    await this.devices().watcher.pollAfresh();
    return fail('invalid-input', err.message);
  };

  /** Select a card that just got a list, if its kid is set up here. */
  private async useCard(volumeId: string): Promise<CardView> {
    const { watcher } = this.devices();
    const updated = (await watcher.pollAfresh()).find((c) => c.volumeId === volumeId);
    if (!updated?.cardId) fail('internal', 'Wrote the card but could not read it back');
    if (updated.localProfileId)
      await this.selectCard(volumeId).catch((err: unknown) =>
        this.deps.log?.('warn', `could not select the card: ${String(err)}`),
      );
    return updated;
  }

  /** "Is this Ava's card?": put its list back from this computer's copy. */
  async restoreCard(volumeId: string): Promise<null> {
    const { mount, volume, cards } = await this.listless(volumeId);
    const restored = await cards.restore(mount, volume).catch(this.listRefused);
    if (!restored) fail('not-found', 'There is no copy of this card on this computer');
    this.deps.log?.('info', `Card ${volumeId}: list restored from this computer's copy`);
    await this.useCard(volumeId);
    return null;
  }

  /** Give a card to another kid. Its music stays as it is. */
  async changeCardOwner(volumeId: string, profileId: string): Promise<null> {
    this.grownUp();
    const { card } = this.usableCard(volumeId);
    if (!card.cardId) fail('invalid-input', 'This card needs an owner first');
    if (card.localProfileId === profileId) return null;
    const [owner, server] = this.newList(profileId);
    const sync = this.syncer();
    if (sync.isRunning(volumeId)) fail('card-busy', 'Still loading music onto this card');
    // A pulled card's load must not carry on for the old kid.
    if (sync.waitingFor() === card.cardId) sync.forgetLost();
    try {
      await sync.changeOwner(card, owner, server, this.guard(volumeId));
    } catch (err) {
      if (err instanceof SyncBusyError) fail('card-busy', err.message);
      if (err instanceof CardSwappedError) fail('not-found', 'That card is not inserted any more');
      throw err;
    }
    this.deps.log?.('info', `Card ${volumeId} given to profile ${profileId}`);
    const wasActive = this.activeCardVolumeId === volumeId;
    if (wasActive) {
      this.activeCardVolumeId = null;
      this.activeProfileId = null;
    }
    await this.devices().watcher.pollAfresh();
    if (wasActive)
      await this.selectCard(volumeId).catch((err: unknown) =>
        this.deps.log?.('warn', `could not select the card: ${String(err)}`),
      );
    return null;
  }

  async startCardOver(volumeId: string, profileId: string): Promise<null> {
    this.grownUp();
    const list = this.newList(profileId);
    const { mount, volume, cards } = await this.listless(volumeId);
    await cards.startOver(mount, volume, ...list).catch(this.listRefused);
    this.deps.log?.('info', `Card ${volumeId} set up again for profile ${profileId}`);
    await this.useCard(volumeId);
    return null;
  }

  // ---- What's on the active card, and loading it ----

  private activeCard(): CardView {
    const card = this.cards().find((c) => c.volumeId === this.activeCardVolumeId);
    if (!card || !card.cardId) fail('not-found', 'Put your card in first');
    return card;
  }

  private syncer(): SyncController {
    if (!this.deps.sync) fail('internal', 'Sync is not available');
    return this.deps.sync;
  }

  cardContents(): Promise<CardContentsView> {
    return this.syncer().contents(this.activeCard());
  }

  async setSelection(input: SelectionInput): Promise<CardContentsView> {
    try {
      const card = this.activeCard();
      if (input.type === 'Audio' && isBookId(input.id))
        fail('invalid-input', 'A chapter only goes on a card with its book');
      const { source } = this.part(input.id);
      const from = { source: source.kind, serverId: source.serverId };
      return await this.syncer().setSelection(
        card,
        from,
        input,
        input.on ? source : undefined,
        this.guard(card.volumeId),
      );
    } catch (err) {
      if (err instanceof SyncBusyError) fail('card-busy', err.message);
      if (err instanceof CardFullError) fail('card-full', err.message);
      throw err;
    }
  }

  otherStuff(): Promise<OtherStuffView[]> {
    return this.syncer().otherStuff(this.activeCard());
  }

  async setOtherRemoval(id: string, on: boolean): Promise<OtherStuffView[]> {
    try {
      const card = this.activeCard();
      return await this.syncer().setOtherRemoval(card, id, on, this.guard(card.volumeId));
    } catch (err) {
      if (err instanceof SyncBusyError) fail('card-busy', err.message);
      if (err instanceof NotInScanError) fail('not-found', err.message);
      throw err;
    }
  }

  async startSync(): Promise<null> {
    const card = this.activeCard();
    const { source, books } = this.activeSession();
    const guard = this.guard(card.volumeId);
    await guard();
    const profileId = this.activeProfileId;
    try {
      this.syncer().start(card, source, books?.source, guard);
      this.loading = profileId;
    } catch (err) {
      if (err instanceof SyncBusyError) fail('card-busy', err.message);
      throw err;
    }
    return null;
  }

  async cancelSync(): Promise<null> {
    this.deps.sync?.cancel();
    return null;
  }

  async sawLoad(): Promise<null> {
    this.deps.sync?.sawLast();
    return null;
  }

  async openCard(volumeId: string): Promise<null> {
    const { watcher, provider } = this.devices();
    const volume = watcher.volume(volumeId);
    if (!volume) fail('not-found', 'That card is not inserted any more');
    if (!provider.mount) fail('invalid-input', 'This computer opens cards by itself');
    try {
      await provider.mount(volume);
    } catch (err) {
      this.deps.log?.('warn', `Could not open card ${volumeId}: ${String(err)}`);
      fail('internal', 'Could not open the card');
    }
    await watcher.poll();
    return null;
  }

  /** Eject several: one that won't go doesn't keep the others in. */
  async ejectCards(volumeIds: string[]): Promise<EjectResult[]> {
    const results: EjectResult[] = [];
    for (const volumeId of new Set(volumeIds)) {
      try {
        await this.ejectCard(volumeId);
        results.push({ volumeId, error: null });
      } catch (err) {
        results.push({ volumeId, error: toAppError(err) });
      }
    }
    return results;
  }

  private async ejectCard(volumeId: string): Promise<void> {
    if (this.deps.sync?.isRunning(volumeId))
      fail('card-busy', 'Still loading music onto this card');
    const { watcher, provider } = this.devices();
    const volume = watcher.volume(volumeId);
    if (!volume) return; // already gone
    try {
      await provider.eject(volume);
    } catch (err) {
      // Two parts of one drive go together: this one may have left with the last.
      const now = (await watcher.pollAfresh(), watcher.volume(volumeId));
      if (now?.mountPoint && err instanceof EjectError)
        fail(err.reason === 'busy' ? 'card-busy' : 'internal', err.message);
      if (now?.mountPoint) throw err;
    }
    if (this.activeCardVolumeId === volumeId) {
      this.activeCardVolumeId = null;
      this.activeProfileId = null;
    }
    await watcher.poll();
  }

  /** The browsing session for a profile, created on first use. */
  session(profileId: string): Session {
    const existing = this.sessions.get(profileId);
    if (existing) return existing;
    const profile = this.deps.settings.get().profiles.find((p) => p.id === profileId);
    if (!profile) fail('no-profile', 'Unknown profile');
    const source = this.openSource(profile);
    // What a folder kid sees depends on their chosen folders, so their cache is their own.
    const { account } = profile;
    const viewer =
      account?.kind === 'folder' ? folderViewer(profile.id, account.folders) : account!.userId;
    const session: Session = {
      source,
      cache: new LibraryCache(this.deps.cacheRoot, source, viewer),
      books: this.openBooks(profile),
    };
    this.sessions.set(profileId, session);
    return session;
  }

  /** A kid whose audiobook sign-in ran out can still use their music. */
  private openBooks(profile: KidProfile): Browsing | undefined {
    const { books } = profile;
    if (!books || !this.hasToken(profile, 'audiobookshelf')) return undefined;
    const config = this.sourceConfig(books.sourceId);
    if (config.kind !== 'audiobookshelf') return undefined;
    const source = this.audiobookshelf(config, profile.id);
    return { source, cache: new LibraryCache(this.deps.cacheRoot, source, books.userId) };
  }

  private audiobookshelf(config: SourceOf<'audiobookshelf'>, profileId: string) {
    const key = tokenKey('audiobookshelf', profileId);
    return new AudiobookshelfSource({
      sourceId: config.id,
      session: new AbsSession({
        fetch: this.deps.fetch,
        url: config.url,
        refreshToken: this.deps.secrets.get(key)!,
        onRefreshToken: (token) => this.deps.secrets.set(key, token),
      }),
      converter: this.deps.converter,
      tempRoot: join(this.deps.cacheRoot, 'converting'),
    });
  }

  /** The music or the audiobook half of the active kid's session, by item ID. */
  private part(itemId: string): Browsing {
    const session = this.activeSession();
    return isBookId(itemId) && session.books ? session.books : session;
  }

  private openSource(profile: KidProfile): ContentSource {
    const { account } = profile;
    if (!account || !this.signedIn(profile))
      fail('unauthorized', 'This kid needs to sign in again');
    const config = this.sourceConfig(account.sourceId);
    if (config.kind === 'folder' && account.kind === 'folder') {
      const file = `${encodeURIComponent(account.userId)}.json`;
      return new FolderSource({
        sourceId: config.id,
        index: this.folderIndex(config),
        folders: account.folders,
        playlists: new PlaylistStore(
          join(this.deps.playlistRoot, config.id, file),
          (level, message) => this.deps.log?.(level, message),
        ),
        converter: this.deps.converter,
        encodeImage: this.deps.encodeImage,
        covers: this.deps.covers,
      });
    }
    const token = this.deps.secrets.get(tokenKey(account.kind, profile.id))!;
    if (config.kind === 'plex') return this.plexSource(config, token);
    if (config.kind === 'audiobookshelf') return this.audiobookshelf(config, profile.id);
    if (config.kind === 'jellyfin' && account.kind === 'jellyfin')
      return this.jellyfin(config.url).forUser(config.id, {
        userId: account.userId,
        accessToken: token,
      });
    return fail('internal', 'Account and source do not match');
  }

  private plexSource(config: SourceOf<'plex'>, token: string): PlexSource {
    return new PlexSource({
      serverId: config.id,
      url: config.url,
      token,
      client: this.plexClient,
      fetch: this.deps.fetch,
      converter: this.deps.converter,
      tempRoot: join(this.deps.cacheRoot, 'converting'),
    });
  }

  /** A Plex server's address can change. Ask plex.tv; true if there is a new one to try. */
  private async relocatePlex(sourceId: string): Promise<boolean> {
    const config = this.sourceConfig(sourceId);
    if (config.kind !== 'plex' || !this.deps.secrets.get(PLEX_ACCOUNT)) return false;
    try {
      const server = (await this.plexServers()).find((x) => x.id === sourceId);
      if (!server) return false;
      const { url, version } = await this.plexTv().reach(server);
      if (url === config.url) return false;
      await this.deps.settings.update((s) => {
        s.sources = s.sources.map((x) => (x.id === sourceId ? { ...config, url, version } : x));
      });
      this.dropSessions(sourceId);
      this.deps.log?.('info', 'Plex server found at a new address');
      return true;
    } catch {
      return false;
    }
  }

  activeSession(): Session {
    if (!this.activeProfileId) fail('no-profile', 'No kid selected');
    return this.session(this.activeProfileId);
  }

  /** Cached library immediately; if there's no cache yet, fetch it. */
  async library(): Promise<LibraryView> {
    const { cache, books } = this.activeSession();
    const profileId = this.activeProfileId!;
    const cached = await cache.loadCached();
    if (!cached) return { ...(await this.refreshLibrary()), fresh: true };
    const shelf = (await books?.cache.loadCached())?.albums ?? [];
    return { profileId, offline: false, ...cached, albums: [...cached.albums, ...shelf] };
  }

  /** Add the audiobooks to a music library. Trouble with one never hides the other. */
  private async withBooks(profileId: string, music: LibraryView): Promise<LibraryView> {
    const kid = this.deps.settings.get().profiles.find((p) => p.id === profileId);
    if (!kid?.books) return music;
    const { books } = this.session(profileId);
    if (!books) return { ...music, booksProblem: 'signed-out' };
    try {
      const { albums } = await books.cache.refresh();
      return { ...music, albums: [...music.albums, ...albums] };
    } catch (err) {
      const { code } = toNetError(err);
      this.deps.log?.('warn', `audiobooks: ${code}`);
      const albums = (await books.cache.loadCached())?.albums ?? [];
      return {
        ...music,
        albums: [...music.albums, ...albums],
        booksProblem: code === 'unauthorized' ? 'signed-out' : 'offline',
      };
    }
  }

  /** Refresh from the server; on network failure fall back to the cache marked offline. */
  async refreshLibrary(): Promise<LibraryView> {
    const profileId = this.activeProfileId;
    const music = await this.refreshMusic();
    return this.withBooks(profileId!, music);
  }

  private async refreshMusic(): Promise<LibraryView> {
    const { cache, source } = this.activeSession();
    const profileId = this.activeProfileId!;
    try {
      const snapshot = await cache.refresh();
      this.expired.delete(profileId);
      return { profileId, offline: false, ...snapshot };
    } catch (err) {
      const net = toNetError(err);
      if (
        source.kind === 'plex' &&
        ['unreachable', 'timeout', 'tls-untrusted', 'not-https'].includes(net.code) &&
        (await this.relocatePlex(source.serverId))
      ) {
        const snapshot = await this.session(profileId)
          .cache.refresh()
          .catch(() => null);
        if (snapshot) return { profileId, offline: false, ...snapshot };
      }
      const signedOut = net.code === 'unauthorized';
      if (signedOut) this.expired.add(profileId);
      const cached = await cache.loadCached();
      if (!cached) throw net;
      // Whatever went wrong, the saved library is better than none: say so, and keep it.
      this.deps.log?.('warn', `library: ${net.code}`);
      return { profileId, offline: !signedOut, signedOut: signedOut || undefined, ...cached };
    }
  }

  albumTracks(albumId: string): Promise<{ tracks: Track[]; fromCache: boolean }> {
    return this.part(albumId).cache.albumTracks(albumId);
  }

  playlistEntries(playlistId: string): Promise<{ entries: PlaylistEntry[]; fromCache: boolean }> {
    return this.activeSession().cache.playlistEntries(playlistId);
  }

  /**
   * After the library was refreshed: have any picks changed at their source since they were
   * loaded? Null if there is no card to say that about.
   */
  async checkPicks(): Promise<CardContentsView | null> {
    const card = this.cards().find((c) => c.volumeId === this.activeCardVolumeId);
    if (!card?.cardId) return null;
    const sync = this.syncer();
    try {
      const { source, books, cache } = this.activeSession();
      const albums = (await cache.loadCached())?.albums ?? [];
      const shelf = (await books?.cache.loadCached())?.albums ?? [];
      const counts = new Map([...albums, ...shelf].map((a) => [a.id, a.trackCount]));
      const queue = (await sync.picks(card)).filter((s) => {
        if (s.remove || s.unavailableSince) return false;
        if (s.type === 'Playlist') return true;
        const count = counts.get(s.id);
        return s.type === 'MusicAlbum' && (!s.content || (!!count && count !== s.content.songs));
      });
      const checked = new Map<string, CheckedPick>();
      let offline = false;
      const worker = async () => {
        for (let s = queue.shift(); s && !offline; s = queue.shift()) {
          const from = sourceOf([source, books?.source], s);
          if (!from) continue;
          try {
            const tracks =
              s.type === 'Playlist'
                ? (await from.playlistEntries(s.id)).map((e) => e.track)
                : await from.albumTracks(s.id);
            // An album with no songs is one that has gone: the next load says so.
            if (s.type === 'Playlist' || tracks.length)
              checked.set(selectionKey(s), { tracks, maxTranscode: from.maxTranscodeBitrate });
          } catch (err) {
            offline = ['unreachable', 'timeout'].includes(toNetError(err).code);
          }
        }
      };
      await Promise.all([worker(), worker()]);
      if (this.activeCardVolumeId !== card.volumeId) return null;
      return await sync.updatePicks(card, checked, this.guard(card.volumeId));
    } catch (err) {
      // A load started, or the card was pulled or swapped: nothing to tell the kid.
      this.deps.log?.('info', `Picks not checked: ${String(err)}`);
      if (!(err instanceof SyncBusyError)) return null;
      return sync.contents(card).catch(() => null);
    }
  }

  /** A playlist changed here: if it is on the card, the card has some catching up to do. */
  private async notePlaylist(e: PlaylistEdit, result: PlaylistEditResult): Promise<void> {
    const card = this.cards().find((c) => c.volumeId === this.activeCardVolumeId);
    if (!card?.cardId || e.op === 'create' || !result.entries || !this.deps.sync) return;
    const { source } = this.activeSession();
    const key = selectionKey({
      source: source.kind,
      serverId: source.serverId,
      type: 'Playlist',
      id: result.playlistId,
    });
    const now: CheckedPick = {
      tracks: result.entries.map((x) => x.track),
      name: e.op === 'rename' ? e.name.slice(0, 200) : undefined,
      maxTranscode: source.maxTranscodeBitrate,
    };
    await this.deps.sync
      .updatePicks(card, new Map([[key, now]]), this.guard(card.volumeId))
      .catch((err) => this.deps.log?.('info', `Pick not updated: ${String(err)}`));
  }

  /** Edit one of the active kid's playlists, with their own token (PLAN Phase 4). */
  async editPlaylist(e: PlaylistEdit): Promise<PlaylistEditResult> {
    const { cache } = this.activeSession();
    const result = await this.editAtSource(e);
    if (result.entries) await cache.savePlaylist(result.playlistId, result.entries);
    await this.notePlaylist(e, result);
    return result;
  }

  private async editAtSource(e: PlaylistEdit): Promise<PlaylistEditResult> {
    const { source } = this.activeSession();
    switch (e.op) {
      case 'create': {
        const playlistId = await source.createPlaylist(e.name, [...new Set(e.trackIds)]);
        const entries = await source.playlistEntries(playlistId);
        return { playlistId, entries, added: entries.length };
      }
      case 'rename':
        await source.renamePlaylist(e.playlistId, e.name);
        break;
      case 'delete':
        await source.deletePlaylist(e.playlistId);
        return { playlistId: e.playlistId, entries: null };
      case 'add': {
        const added = await source.addToPlaylist(e.playlistId, e.trackIds);
        return {
          playlistId: e.playlistId,
          entries: await source.playlistEntries(e.playlistId),
          added: added.length,
        };
      }
      case 'remove':
        await source.removeFromPlaylist(e.playlistId, e.entryIds);
        break;
      case 'move':
        await source.movePlaylistEntry(e.playlistId, e.entryId, e.newIndex);
        break;
    }
    return { playlistId: e.playlistId, entries: await source.playlistEntries(e.playlistId) };
  }

  async search(term: string): Promise<SearchResults> {
    const { source, books } = this.activeSession();
    const q = term.slice(0, 100);
    const [music, shelf] = await Promise.all([
      source.search(q),
      books?.source.search(q).catch(() => null),
    ]);
    return shelf ? { ...music, albums: [...music.albums, ...shelf.albums] } : music;
  }

  /** Song preview for the jfaudio:// protocol, via the active kid's account. */
  fetchPreview(trackId: string, range?: string, signal?: AbortSignal): Promise<Response> {
    return this.part(trackId).source.fetchPreview(trackId, range, signal);
  }

  /** Cover bytes for the jfimg:// protocol, via the active kid's account. */
  fetchCover(itemId: string, tag: string | undefined, size: number): Promise<Response> {
    return this.part(itemId).source.fetchCover(itemId, tag, size);
  }
}

export const imagesDir = (userData: string) => join(userData, 'cache', 'images');
