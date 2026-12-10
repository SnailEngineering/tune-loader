import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type {
  AccountWarning,
  AppError,
  AppState,
  LibraryView,
  NewKidInput,
  ProfileView,
  Result,
  ServerView,
} from '@shared/ipc';
import type { PlaylistEntry, SearchResults, Track } from '@shared/library';
import { HexColor } from '@shared/schemas/common';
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
  settings: SettingsStore;
  secrets: SecretStore;
  fetch: FetchLike;
  cacheRoot: string;
  deviceId: string;
  deviceName: string;
  appVersion: string;
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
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

  constructor(private readonly deps: ServicesDeps) {}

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
  async connectServer(rawUrl: string): Promise<ServerView> {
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

  search(term: string): Promise<SearchResults> {
    return this.activeSession().source.search(term.slice(0, 100));
  }

  /** Cover bytes for the jfimg:// protocol, via the active kid's account. */
  fetchCover(itemId: string, tag: string | undefined, size: number): Promise<Response> {
    return this.activeSession().source.fetchCover(itemId, tag, size);
  }
}

export const imagesDir = (userData: string) => join(userData, 'cache', 'images');
