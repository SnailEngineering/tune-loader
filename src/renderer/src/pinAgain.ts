import type { TuneLoaderApi } from '@shared/ipc';

/**
 * An unlock runs out after a while, also under a half-filled form. A call main turns down for that
 * asks for the PIN again and is then sent once more, so nothing typed is lost.
 */

/** Shows the pad; false if the grown-up gave up. */
type Ask = () => Promise<boolean>;
let ask: Ask | null = null;
/** The pad that is up: calls refused meanwhile wait for the same one. */
let asking: Promise<boolean> | null = null;

/** Only while a grown-ups' screen is up: a kid never gets a pad out of nowhere. */
export function onLocked(show: Ask): () => void {
  ask = show;
  return () => {
    if (ask === show) ask = null;
  };
}

function unlocked(): Promise<boolean> {
  if (!ask) return Promise.resolve(false);
  asking ??= ask().finally(() => (asking = null));
  return asking;
}

const refused = (answer: unknown) =>
  (answer as { error?: { code?: string } } | null)?.error?.code === 'parent-locked';

/** Main checks the PIN before it does anything, so sending a refused call again is safe. */
export function pinAgain(api: TuneLoaderApi): TuneLoaderApi {
  const wrap = (call: (...args: unknown[]) => Promise<unknown>) => {
    return async (...args: unknown[]) => {
      for (;;) {
        const answer = await call(...args);
        if (!refused(answer) || !(await unlocked())) return answer;
      }
    };
  };
  return Object.fromEntries(
    // The on… ones subscribe: they answer at once, with a way to stop.
    Object.entries(api).map(([name, call]) => [name, name.startsWith('on') ? call : wrap(call)]),
  ) as unknown as TuneLoaderApi;
}
