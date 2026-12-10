/**
 * `--smoke-test` (docs/CI-WOODPECKER.md): start, check the renderer drew the app and the card
 * provider answers, log the result and return an exit code. Used by the Pi CI job after
 * installing a fresh .deb.
 */
export interface SmokeDeps {
  /** Resolves true once the renderer has loaded and drawn something. */
  rendererReady: () => Promise<boolean>;
  /** One device-provider listing (lsblk / diskutil / PowerShell). */
  listCards: () => Promise<unknown[]>;
  log: (level: 'info' | 'error', message: string) => void;
  timeoutMs?: number;
}

export const SMOKE_OK = 'smoke ok';

export async function runSmokeTest(deps: SmokeDeps): Promise<number> {
  const timeoutMs = deps.timeoutMs ?? 60_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    const ready = await Promise.race([deps.rendererReady(), timeout]);
    if (!ready) throw new Error('renderer did not load');
    const cards = await Promise.race([deps.listCards(), timeout]);
    deps.log('info', `${SMOKE_OK}: renderer loaded, ${cards.length} volume(s) listed`);
    return 0;
  } catch (err) {
    deps.log('error', `smoke failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    clearTimeout(timer);
  }
}
