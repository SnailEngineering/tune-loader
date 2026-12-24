import { NetError, toNetError } from './errors';

/** Electron `net.fetch` in the app (OS/NSS trust store, PLAN Q3), plain `fetch` in tests. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function codeFor(status: number) {
  if (status === 404) return 'not-found';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  return status >= 500 ? 'server-error' : 'bad-response';
}

/** Fetch and return the response if it succeeded; otherwise throw a NetError. */
export async function okResponse(
  fetchImpl: FetchLike,
  url: string | URL,
  what: string,
  init: RequestInit = {},
): Promise<Response> {
  try {
    const res = await fetchImpl(url, init);
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new NetError(codeFor(res.status), `${what} ${res.status}`, res.status);
    }
    return res;
  } catch (err) {
    throw toNetError(err);
  }
}

/** `okResponse` plus JSON parsing, with a timeout. Empty bodies give null. */
export async function fetchJson<T>(
  fetchImpl: FetchLike,
  url: string | URL,
  what: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = 30_000, ...rest } = init;
  const res = await okResponse(fetchImpl, url, what, {
    ...rest,
    signal: AbortSignal.timeout(timeoutMs),
  });
  try {
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  } catch (err) {
    const net = toNetError(err);
    throw net.code === 'timeout' ? net : new NetError('bad-response', `${what}: not JSON`);
  }
}
