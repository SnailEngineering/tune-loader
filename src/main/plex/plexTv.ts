import { NetError } from '../net/errors';
import { fetchJson, type FetchLike } from '../net/fetch';

/**
 * plex.tv: sign-in, the servers an account can reach, and Plex Home users (docs/SOURCES.md).
 * Tokens stay in main. They only ever go to plex.tv or, over HTTPS, to the user's own server.
 */

export interface PlexClientInfo {
  /** Stable per-install ID. */
  clientId: string;
  appVersion: string;
}

export interface PlexServer {
  id: string;
  name: string;
  /** This account's token for this server. */
  accessToken: string;
  connections: { uri: string; local: boolean; relay: boolean }[];
}

export interface PlexHomeUser {
  id: string;
  name: string;
  needsPin: boolean;
  isAdmin: boolean;
}

const API = 'https://clients.plex.tv/api/v2';
const PROBE_MS = 5000;

export function plexHeaders(c: PlexClientInfo, token?: string): Record<string, string> {
  return {
    Accept: 'application/json',
    'X-Plex-Product': 'Tune Loader',
    'X-Plex-Version': c.appVersion,
    'X-Plex-Client-Identifier': c.clientId,
    ...(token ? { 'X-Plex-Token': token } : {}),
  };
}

export class PlexTv {
  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly client: PlexClientInfo,
  ) {}

  private call<T>(path: string, what: string, token?: string, method = 'GET'): Promise<T> {
    return fetchJson<T>(this.fetchImpl, `${API}${path}`, what, {
      method,
      headers: plexHeaders(this.client, token),
    });
  }

  /** Start browser sign-in: open `url`, then poll `pinToken(id)`. */
  async startPin(): Promise<{ id: number; url: string }> {
    const pin = await this.call<{ id?: number; code?: string }>(
      '/pins?strong=true',
      'Plex sign-in',
      undefined,
      'POST',
    );
    if (!pin?.id || !pin.code) throw new NetError('bad-response', 'Plex sent no sign-in code');
    const q = new URLSearchParams({
      clientID: this.client.clientId,
      code: pin.code,
      'context[device][product]': 'Tune Loader',
    });
    return { id: pin.id, url: `https://app.plex.tv/auth#?${q.toString()}` };
  }

  /** The account token once the grown-up has signed in; null while waiting. */
  async pinToken(id: number): Promise<string | null> {
    const pin = await this.call<{ authToken?: string | null }>(`/pins/${id}`, 'Plex sign-in');
    return pin?.authToken || null;
  }

  async servers(token: string): Promise<PlexServer[]> {
    type Resource = {
      name?: string;
      clientIdentifier?: string;
      provides?: string;
      accessToken?: string | null;
      connections?: { uri?: string; local?: boolean; relay?: boolean }[];
    };
    const all = await this.call<Resource[]>(
      '/resources?includeHttps=1&includeRelay=1',
      'Plex servers',
      token,
    );
    return (Array.isArray(all) ? all : [])
      .filter((r) => r.provides?.split(',').includes('server'))
      .filter((r) => r.clientIdentifier && r.accessToken)
      .map((r) => ({
        id: r.clientIdentifier!,
        name: r.name || 'Plex',
        accessToken: r.accessToken!,
        connections: (r.connections ?? [])
          .filter((c) => c.uri?.startsWith('https://')) // never send a token unencrypted
          .map((c) => ({ uri: c.uri!, local: !!c.local, relay: !!c.relay })),
      }));
  }

  async homeUsers(token: string): Promise<PlexHomeUser[]> {
    type User = {
      uuid?: string;
      title?: string;
      username?: string | null;
      protected?: boolean;
      admin?: boolean;
    };
    const res = await this.call<{ users?: User[] }>('/home/users', 'Plex Home', token);
    return (res?.users ?? [])
      .filter((u) => u.uuid)
      .map((u) => ({
        id: u.uuid!,
        name: u.title || u.username || 'Plex user',
        needsPin: !!u.protected,
        isAdmin: !!u.admin,
      }));
  }

  /** Become a Home user. The result is a plex.tv token: get the server's from `servers()`. */
  async switchTo(token: string, userId: string, pin?: string): Promise<string> {
    const q = pin ? `?${new URLSearchParams({ pin }).toString()}` : '';
    const res = await this.call<{ authToken?: string }>(
      `/home/users/${encodeURIComponent(userId)}/switch${q}`,
      'Plex user switch',
      token,
      'POST',
    );
    if (!res?.authToken) throw new NetError('bad-response', 'Plex sent no token for that user');
    return res.authToken;
  }

  /** The best address that really is this server: home network, then internet, then relay. */
  async reach(server: PlexServer): Promise<{ url: string; version: string }> {
    const rank = (c: PlexServer['connections'][number]) => (c.relay ? 2 : c.local ? 0 : 1);
    for (const r of [0, 1, 2]) {
      const tries = server.connections.filter((c) => rank(c) === r).map((c) => this.probe(c.uri));
      const all = await Promise.all(tries.map((t) => t.catch(() => null)));
      const good = all.find((x) => x?.id === server.id);
      if (good) return { url: good.url, version: good.version };
    }
    throw new NetError('unreachable', `Can't reach the Plex server ${server.name}`);
  }

  private async probe(uri: string): Promise<{ url: string; id?: string; version: string }> {
    type Identity = { MediaContainer?: { machineIdentifier?: string; version?: string } };
    const url = uri.replace(/\/+$/, '');
    const res = await fetchJson<Identity>(this.fetchImpl, `${url}/identity`, 'Plex server', {
      headers: { Accept: 'application/json' },
      timeoutMs: PROBE_MS,
    });
    const { machineIdentifier: id, version = '' } = res?.MediaContainer ?? {};
    return { url, id, version };
  }
}
