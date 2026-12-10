import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type {
  AccountWarning,
  AppError,
  AppState,
  CardContentsView,
  CardView,
  OtherStuffView,
  ParentStatusView,
  PlaylistEdit,
  PlaylistEditResult,
  SelectionInput,
  LibraryView,
  NewKidInput,
  ProfileView,
  Result,
  ServerView,
} from '@shared/ipc';
import type { PlaylistEntry, SearchResults, Track } from '@shared/library';
import { HexColor } from '@shared/schemas/common';
import type { CardManifest } from '@shared/schemas/manifest';
import type { CardStore } from '../cards/cardStore';
import type { DeviceWatcher } from '../devices/watcher';
import { ParentLockedError, type ParentLock } from './parentLock';
import {
  CardFullError,
  NotInScanError,
  SyncBusyError,
  type SyncController,
} from './syncController';
import type { DeviceProvider } from '../devices/types';
import { EjectError } from '../devices/types';
import {
  JellyfinServer,
  normalizeServerUrl,
  type FetchLike,
  type JellyfinSource,
} from '../jellyfin/client';
import { LibraryCache } from '../library/libraryCache';
import { NetError, toNetError } from '../net/errors';
import type { SecretStore } from '../storage/secretStore';
import type { SettingsStore } from '../storage/settingsStore';

/**
 * Main-process application state: the configured server, kid profiles and one browsing
 * session (ContentSource + LibraryCache) per signed-in kid (PLAN Q2). Everything the IPC
 * layer exposes goes through here, so it can be tested without Electron.
 */

export interface ServicesDeps {
  /** Grown-ups PIN; absent in some tests (then nothing is locked). */
  parent?: ParentLock;
  settings: SettingsStore;
  secrets: SecretStore;
  fetch: FetchLike;
  cacheRoot: string;
  deviceId: string;
  deviceName: string;
  appVersion: string;
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  /** Card detection; absent in tests that only exercise Jellyfin. */
  devices?: { watcher: DeviceWatcher; provider: DeviceProvider; cards: CardStore };
  sync?: SyncController;
}

interface Session {
  source: JellyfinSource;
  cache: LibraryCache;
}

const tokenKey = (profileId: string) => `jellyfin-token:${profileId}`;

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

export class AppServices {
  private sessions = new Map<string, Session>();
  private activeProfileId: string | null = null;
  private activeCardVolumeId: string | null = null;
  private resuming = false;

  constructor(private readonly deps: ServicesDeps) {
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

  private server(url?: string): JellyfinServer {
    const serverUrl = url ?? this.deps.settings.get().server?.url;
    if (!serverUrl) fail('no-server', 'No server configured yet');
    return new JellyfinServer({
      serverUrl,
      fetch: this.deps.fetch,
      deviceId: this.deps.deviceId,
      deviceName: this.deps.deviceName,
      appVersion: this.deps.appVersion,
    });
  }

  state(): AppState {
    const s = this.deps.settings.get();
    return {
      server: s.server
        ? { url: s.server.url, id: s.server.id, name: s.server.name, version: s.server.version }
        : null,
      profiles: s.profiles.map((p) => this.profileView(p.id)!),
      activeProfileId: this.activeProfileId,
      activeCardVolumeId: this.activeCardVolumeId,
      sync: this.deps.sync?.status() ?? { running: false, progress: null, waitingFor: null },
    };
  }

  private profileView(profileId: string): ProfileView | null {
    const p = this.deps.settings.get().profiles.find((x) => x.id === profileId);
    if (!p) return null;
    return {
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      color: p.color,
      jellyfinUserName: p.jellyfin?.userName,
      signedIn: !!p.jellyfin && this.deps.secrets.get(tokenKey(p.id)) !== null,
    };
  }

  /** Validate the address, check the server is Jellyfin 12+, and save it (PLAN Q1, Q3). */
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

  async connectServer(rawUrl: string): Promise<ServerView> {
    this.grownUp();
    let url: string;
    try {
      url = normalizeServerUrl(rawUrl);
    } catch {
      fail('invalid-input', 'That does not look like a web address');
    }
    const info = await this.server(url).publicInfo();
    const previous = this.deps.settings.get().server;
    await this.deps.settings.update((s) => {
      s.server = { url, id: info.id, name: info.name, version: info.version };
      // A different server means every kid must sign in again.
      if (previous && previous.id !== info.id)
        s.profiles = s.profiles.map(({ jellyfin: _j, ...rest }) => rest);
    });
    if (previous && previous.id !== info.id) {
      this.sessions.clear();
      for (const key of this.deps.secrets.keys()) await this.deps.secrets.delete(key);
    }
    this.deps.log?.('info', `Connected to ${info.name} (Jellyfin ${info.version})`);
    return { url, ...info };
  }

  /** Sign a kid's own Jellyfin account in and create their profile (PLAN Q2). */
  async addKid(input: NewKidInput): Promise<{ profile: ProfileView; warnings: AccountWarning[] }> {
    this.grownUp();
    const name = input.name.trim();
    if (!name || name.length > 40) fail('invalid-input', 'Name must be 1 to 40 characters');
    if (!HexColor.safeParse(input.color).success) fail('invalid-input', 'Pick a color');
    const serverId = this.deps.settings.get().server?.id;
    if (!serverId) fail('no-server', 'Connect to the server first');

    const server = this.server();
    const user = await server.signInWithPassword(input.jellyfinUserName.trim(), input.password);
    const policy = await server.forUser(serverId, user).policy();
    const warnings: AccountWarning[] = [];
    if (policy.isAdministrator) warnings.push({ code: 'is-admin' });
    if (!policy.canDownload) warnings.push({ code: 'no-download' });
    if (!policy.canTranscodeAudio) warnings.push({ code: 'no-transcode' });

    const id = `p-${randomUUID()}`;
    await this.deps.secrets.set(tokenKey(id), user.accessToken);
    await this.deps.settings.update((s) => {
      s.profiles.push({
        id,
        name,
        avatar: input.avatar,
        color: input.color,
        jellyfin: { userId: user.userId, userName: user.userName },
      });
    });
    this.deps.log?.('info', `Added kid profile ${id} for Jellyfin user ${user.userName}`);
    return { profile: this.profileView(id)!, warnings };
  }

  async removeKid(profileId: string): Promise<null> {
    this.grownUp();
    await this.deps.secrets.delete(tokenKey(profileId));
    await this.deps.settings.update((s) => {
      s.profiles = s.profiles.filter((p) => p.id !== profileId);
    });
    this.sessions.delete(profileId);
    if (this.activeProfileId === profileId) this.activeProfileId = null;
    return null;
  }

  async setActiveProfile(profileId: string): Promise<null> {
    this.session(profileId);
    this.activeProfileId = profileId;
    this.activeCardVolumeId = null; // browse-only
    return null;
  }

  // ---- Cards (PLAN §3.4, §4.2) ----

  /** Which local profile owns a card: same profile ID, else same Jellyfin account. */
  matchProfile(owner: CardManifest['owner']): string | null {
    const profiles = this.deps.settings.get().profiles;
    return (
      profiles.find((p) => p.id === owner.profileId)?.id ??
      (owner.jellyfinUserId
        ? profiles.find((p) => p.jellyfin?.userId === owner.jellyfinUserId)?.id
        : undefined) ??
      null
    );
  }

  private devices() {
    if (!this.deps.devices) fail('internal', 'Card detection is not available');
    return this.deps.devices;
  }

  cards(): CardView[] {
    return this.deps.devices?.watcher.cards() ?? [];
  }

  private usableCard(volumeId: string): { card: CardView; mount: string } {
    const card = this.cards().find((c) => c.volumeId === volumeId);
    if (!card) fail('not-found', 'That card is not inserted any more');
    if (card.problems.length)
      fail('invalid-input', `This card can't be used: ${card.problems.join(', ')}`);
    return { card, mount: card.mountPoint };
  }

  /** Called by main whenever the watcher reports a change. */
  onCardsChanged(cards: CardView[]): void {
    if (this.activeCardVolumeId && !cards.some((c) => c.volumeId === this.activeCardVolumeId)) {
      this.deps.log?.('info', 'Active card was removed');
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
    return null;
  }

  async claimCard(volumeId: string, profileId: string): Promise<CardView> {
    const { card, mount } = this.usableCard(volumeId);
    if (card.cardId) fail('invalid-input', 'This card already belongs to someone');
    const settings = this.deps.settings.get();
    const profile = settings.profiles.find((p) => p.id === profileId);
    if (!profile) fail('no-profile', 'Unknown profile');
    if (!settings.server) fail('no-server', 'No server configured yet');
    const { watcher, cards } = this.devices();
    const volume = watcher.volume(volumeId);
    if (!volume) fail('not-found', 'That card is not inserted any more');
    await cards.claim(
      mount,
      volume,
      {
        profileId: profile.id,
        name: profile.name,
        avatar: profile.avatar,
        color: profile.color,
        jellyfinUserId: profile.jellyfin?.userId,
      },
      { id: settings.server.id, name: settings.server.name },
      { preset: settings.player.preset, musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    );
    this.deps.log?.('info', `Card ${volumeId} claimed for profile ${profile.id}`);
    const updated = (await watcher.poll()).find((c) => c.volumeId === volumeId);
    if (!updated?.cardId) fail('internal', 'Claimed the card but could not read it back');
    await this.selectCard(volumeId);
    return updated;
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
    const server = this.deps.settings.get().server;
    if (!server) fail('no-server', 'No server configured yet');
    try {
      const card = this.activeCard();
      const source = input.on ? this.activeSession().source : undefined;
      return await this.syncer().setSelection(card, server.id, input, source);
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
      return await this.syncer().setOtherRemoval(this.activeCard(), id, on);
    } catch (err) {
      if (err instanceof SyncBusyError) fail('card-busy', err.message);
      if (err instanceof NotInScanError) fail('not-found', err.message);
      throw err;
    }
  }

  async startSync(): Promise<null> {
    const card = this.activeCard();
    const { source } = this.activeSession();
    try {
      this.syncer().start(card, source);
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

  async ejectCard(volumeId: string): Promise<null> {
    if (this.deps.sync?.isRunning(volumeId))
      fail('card-busy', 'Still loading music onto this card');
    const { watcher, provider } = this.devices();
    const volume = watcher.volume(volumeId);
    if (!volume) return null; // already gone
    try {
      await provider.eject(volume);
    } catch (err) {
      if (err instanceof EjectError)
        fail(err.reason === 'busy' ? 'card-busy' : 'internal', err.message);
      throw err;
    }
    if (this.activeCardVolumeId === volumeId) {
      this.activeCardVolumeId = null;
      this.activeProfileId = null;
    }
    await watcher.poll();
    return null;
  }

  /** The browsing session for a profile, created on first use. */
  session(profileId: string): Session {
    const existing = this.sessions.get(profileId);
    if (existing) return existing;
    const settings = this.deps.settings.get();
    const profile = settings.profiles.find((p) => p.id === profileId);
    if (!profile) fail('no-profile', 'Unknown profile');
    if (!settings.server) fail('no-server', 'No server configured yet');
    const token = this.deps.secrets.get(tokenKey(profileId));
    if (!profile.jellyfin || !token) fail('unauthorized', 'This kid needs to sign in again');
    const source = this.server().forUser(settings.server.id, {
      userId: profile.jellyfin.userId,
      accessToken: token,
    });
    const session = {
      source,
      cache: new LibraryCache(this.deps.cacheRoot, source, profile.jellyfin.userId),
    };
    this.sessions.set(profileId, session);
    return session;
  }

  activeSession(): Session {
    if (!this.activeProfileId) fail('no-profile', 'No kid selected');
    return this.session(this.activeProfileId);
  }

  /** Cached library immediately; if there's no cache yet, fetch it. */
  async library(): Promise<LibraryView> {
    const { cache } = this.activeSession();
    const cached = await cache.loadCached();
    if (cached) return { profileId: this.activeProfileId!, offline: false, ...cached };
    return this.refreshLibrary();
  }

  /** Refresh from the server; on network failure fall back to the cache marked offline. */
  async refreshLibrary(): Promise<LibraryView> {
    const { cache } = this.activeSession();
    const profileId = this.activeProfileId!;
    try {
      return { profileId, offline: false, ...(await cache.refresh()) };
    } catch (err) {
      const net = toNetError(err);
      const cached = await cache.loadCached();
      if (cached && ['unreachable', 'timeout', 'server-error'].includes(net.code)) {
        return { profileId, offline: true, ...cached };
      }
      throw net;
    }
  }

  albumTracks(albumId: string): Promise<{ tracks: Track[]; fromCache: boolean }> {
    return this.activeSession().cache.albumTracks(albumId);
  }

  playlistEntries(playlistId: string): Promise<PlaylistEntry[]> {
    return this.activeSession().source.playlistEntries(playlistId);
  }

  /** Edit one of the active kid's playlists, with their own token (PLAN Phase 4). */
  async editPlaylist(e: PlaylistEdit): Promise<PlaylistEditResult> {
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

  search(term: string): Promise<SearchResults> {
    return this.activeSession().source.search(term.slice(0, 100));
  }

  /** Song preview for the jfaudio:// protocol, via the active kid's account. */
  fetchPreview(trackId: string, range?: string, signal?: AbortSignal): Promise<Response> {
    return this.activeSession().source.fetchPreview(trackId, range, signal);
  }

  /** Cover bytes for the jfimg:// protocol, via the active kid's account. */
  fetchCover(itemId: string, tag: string | undefined, size: number): Promise<Response> {
    return this.activeSession().source.fetchCover(itemId, tag, size);
  }
}

export const imagesDir = (userData: string) => join(userData, 'cache', 'images');
