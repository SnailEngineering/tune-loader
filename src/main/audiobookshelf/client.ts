import { NetError } from '../net/errors';
import { fetchJson, okResponse, type FetchLike } from '../net/fetch';
import { idleFetch } from '../net/idle';

/** Talking to an Audiobookshelf server: who it is, signing in, and staying signed in. */

export interface AbsUser {
  userId: string;
  userName: string;
  isAdmin: boolean;
  canDownload: boolean;
  accessToken: string;
  refreshToken: string;
}

interface LoginResponse {
  user?: {
    id?: string;
    username?: string;
    type?: string;
    permissions?: { download?: boolean };
    accessToken?: string;
    refreshToken?: string;
  };
}

export async function absStatus(fetchImpl: FetchLike, url: string): Promise<{ version: string }> {
  const s = await fetchJson<{ app?: string; serverVersion?: string } | null>(
    fetchImpl,
    `${url}/status`,
    'Audiobookshelf',
    { timeoutMs: 15_000 },
  );
  if (s?.app !== 'audiobookshelf')
    throw new NetError('not-found', 'That address is not an Audiobookshelf server');
  return { version: s.serverVersion ?? '' };
}

export async function absSignIn(
  fetchImpl: FetchLike,
  url: string,
  username: string,
  password: string,
): Promise<AbsUser> {
  const res = await fetchJson<LoginResponse | null>(fetchImpl, `${url}/login`, 'Sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-return-tokens': 'true' },
    body: JSON.stringify({ username, password }),
  });
  const u = res?.user;
  if (!u?.id) throw new NetError('bad-response', 'Sign-in: unexpected answer');
  // Older servers only have tokens that never expire and are being removed.
  if (!u.accessToken || !u.refreshToken)
    throw new NetError('server-too-old', 'This Audiobookshelf is too old');
  return {
    userId: u.id,
    userName: u.username ?? username,
    isAdmin: u.type === 'root' || u.type === 'admin',
    canDownload: u.permissions?.download === true,
    accessToken: u.accessToken,
    refreshToken: u.refreshToken,
  };
}

/**
 * One kid's sign-in. Access tokens last about an hour; each refresh token works once and is
 * replaced by a new one, which `onRefreshToken` must store before the old one is forgotten.
 */
export class AbsSession {
  private access: string | null = null;
  private refreshing: Promise<string> | null = null;

  constructor(
    private readonly deps: {
      fetch: FetchLike;
      url: string;
      refreshToken: string;
      onRefreshToken: (token: string) => Promise<void>;
    },
  ) {
    this.refreshToken = deps.refreshToken;
  }
  private refreshToken: string;

  private refresh(): Promise<string> {
    this.refreshing ??= (async () => {
      const res = await fetchJson<LoginResponse | null>(
        this.deps.fetch,
        `${this.deps.url}/auth/refresh`,
        'Audiobookshelf sign-in',
        { method: 'POST', headers: { 'x-refresh-token': this.refreshToken } },
      );
      const { accessToken, refreshToken } = res?.user ?? {};
      if (!accessToken) throw new NetError('unauthorized', 'Signed out of Audiobookshelf');
      if (refreshToken && refreshToken !== this.refreshToken) {
        this.refreshToken = refreshToken;
        await this.deps.onRefreshToken(refreshToken);
      }
      return (this.access = accessToken);
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async withToken<T>(call: (token: string) => Promise<T>): Promise<T> {
    const token = this.access ?? (await this.refresh());
    try {
      return await call(token);
    } catch (err) {
      if (!(err instanceof NetError) || err.code !== 'unauthorized') throw err;
      if (this.access === token) this.access = null;
      return call(this.access ?? (await this.refresh()));
    }
  }

  json<T>(path: string): Promise<T> {
    return this.withToken((token) =>
      fetchJson<T>(this.deps.fetch, `${this.deps.url}${path}`, 'Audiobookshelf', {
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: 60_000,
      }),
    );
  }

  get(path: string, what: string, signal?: AbortSignal, range?: string): Promise<Response> {
    return this.withToken((token) =>
      okResponse(idleFetch(this.deps.fetch), `${this.deps.url}${path}`, what, {
        headers: { Authorization: `Bearer ${token}`, ...(range && { Range: range }) },
        signal,
      }),
    );
  }
}
