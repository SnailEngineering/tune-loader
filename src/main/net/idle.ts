import { NetError, toNetError } from './errors';
import type { FetchLike } from './fetch';

/**
 * Limits on silence, not on total time: a big audiobook on a slow network may take an hour, but a
 * server that sends nothing is gone. A server may need a while to start converting.
 */
export const HEADERS_MS = 60_000;
export const IDLE_MS = 30_000;

/** `work`, or the signal's reason as soon as it aborts: not every call can be aborted. */
export async function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  work.catch(() => undefined);
  signal.throwIfAborted();
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop);
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

async function within<T>(work: Promise<T>, ms: number, giveUp: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const silence = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new NetError('timeout', 'The server stopped sending'));
      giveUp();
    }, ms);
  });
  try {
    return await Promise.race([work, silence]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `body`, failing if `idleMs` go by with someone waiting for data. A reader that pauses (a song
 * preview) isn't a stall. `drop` lets go of whatever feeds it.
 */
export function idleBody(
  body: ReadableStream<Uint8Array>,
  idleMs: number,
  drop: () => void,
  signal?: AbortSignal | null,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await within(reader.read(), idleMs, drop);
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (err) {
          throw signal?.aborted ? err : toNetError(err);
        }
      },
      cancel(reason) {
        drop();
        return reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/** `fetchImpl` for audio and covers: the answer and each part of it must keep coming. */
export function idleFetch(
  fetchImpl: FetchLike,
  { headersMs = HEADERS_MS, idleMs = IDLE_MS } = {},
): FetchLike {
  return async (input, init = {}) => {
    const abort = new AbortController();
    const drop = () => abort.abort();
    const signal = init.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal;
    const res = await within(fetchImpl(input, { ...init, signal }), headersMs, drop);
    if (!res.body) return res;
    return new Response(idleBody(res.body, idleMs, drop, init.signal), {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
}
