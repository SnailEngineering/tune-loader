import { describe, expect, it } from 'vitest';
import { idleFetch } from './idle';

const LIMITS = { headersMs: 80, idleMs: 80 };
const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A server: answers after `headers` ms, then a chunk after each of `gaps`; null never comes. */
function server(headers: number | null, gaps: (number | null)[]) {
  const seen: { signal?: AbortSignal } = {};
  const fetch = idleFetch(async (_url, init) => {
    const signal = init!.signal!;
    seen.signal = signal;
    const aborted = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    );
    aborted.catch(() => undefined);
    const wait = (ms: number | null) => Promise.race([ms === null ? aborted : later(ms), aborted]);
    await wait(headers);
    let i = 0;
    return new Response(
      new ReadableStream(
        {
          async pull(c) {
            if (i === gaps.length) return c.close();
            await wait(gaps[i++]!);
            c.enqueue(new Uint8Array([i]));
          },
        },
        { highWaterMark: 0 },
      ),
      { status: 206, headers: { 'content-range': 'bytes 0-1/2' } },
    );
  }, LIMITS);
  return { fetch, seen };
}

const timeout = { name: 'NetError', code: 'timeout' };

describe('idleFetch', () => {
  it('gives up when no answer comes, and drops the request', async () => {
    const s = server(null, []);
    await expect(s.fetch('http://x')).rejects.toMatchObject(timeout);
    expect(s.seen.signal!.aborted).toBe(true);
  });

  it('gives up when the data stops half way', async () => {
    const s = server(0, [0, null]);
    const res = await s.fetch('http://x');
    await expect(res.arrayBuffer()).rejects.toMatchObject(timeout);
    expect(s.seen.signal!.aborted).toBe(true);
  });

  it('lets a slow, steady download take as long as it likes', async () => {
    const s = server(50, [50, 50, 50, 50]);
    const res = await s.fetch('http://x');
    expect([res.status, res.headers.get('content-range')]).toEqual([206, 'bytes 0-1/2']);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  it('does not count a reader that pauses', async () => {
    const s = server(0, [0, 0]);
    const reader = (await s.fetch('http://x')).body!.getReader();
    await reader.read();
    await later(200);
    expect((await reader.read()).value).toEqual(new Uint8Array([2]));
  });

  it("passes on the caller's abort", async () => {
    const stop = new AbortController();
    const s = server(0, [null]);
    const res = await s.fetch('http://x', { signal: stop.signal });
    const read = res.arrayBuffer();
    stop.abort();
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.seen.signal!.aborted).toBe(true);
  });

  it('drops the request when the reader cancels', async () => {
    const s = server(0, [null]);
    await (await s.fetch('http://x')).body!.cancel();
    expect(s.seen.signal!.aborted).toBe(true);
  });

  it('reports a dropped connection as a network error', async () => {
    const fetch = idleFetch(
      async () =>
        new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) })),
    );
    await expect((await fetch('http://x')).arrayBuffer()).rejects.toMatchObject({
      name: 'NetError',
    });
  });
});
