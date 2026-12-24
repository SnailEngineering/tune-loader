/**
 * Whether a request to quit, or to close the window where that quits, has to wait: not while
 * music is loading until someone agrees, and then only until the load has tidied up.
 */

export interface QuitGuardDeps {
  loading: () => boolean;
  /** True to stop loading and quit. */
  ask: () => Promise<boolean>;
  /** Cancel the load; resolves once it has ended. */
  stop: () => Promise<void>;
  quit: () => void;
  /** How long a load gets to tidy up before quitting anyway. */
  waitMs?: number;
}

export function quitGuard(deps: QuitGuardDeps) {
  let state: 'idle' | 'busy' | 'go' = 'idle';

  const decide = async () => {
    // A question that can't be asked must not leave an app that can't be quit.
    if (!(await deps.ask().catch(() => true))) {
      if (state === 'busy') state = 'idle';
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      deps.stop().catch(() => undefined),
      new Promise((r) => (timer = setTimeout(r, deps.waitMs ?? 10_000))),
    ]);
    clearTimeout(timer);
    state = 'go';
    deps.quit();
  };

  return {
    /** True to hold the request back: the question is asked, and `quit` called on a yes. */
    hold(): boolean {
      if (state === 'go') return false;
      if (state === 'idle') {
        if (!deps.loading()) return false;
        state = 'busy';
        void decide();
      }
      return true;
    },
    /** The computer is shutting down: don't stand in the way. */
    shutdown(): void {
      state = 'go';
    },
  };
}
