/** Brings a crashed window back. A load runs on in main meanwhile, and shows again afterwards. */

export interface WindowRescueDeps {
  reload: () => void;
  /** It keeps crashing: whether to try once more. */
  ask: () => Promise<boolean>;
  quit: () => void;
  log: (message: string) => void;
  now?: () => number;
}

/** So many crashes this close together, and loading it again by itself won't help. */
const CRASHES = 3;
const WITHIN_MS = 60_000;

export function windowRescue(deps: WindowRescueDeps) {
  const now = deps.now ?? Date.now;
  let crashes: number[] = [];
  return async ({ reason, exitCode }: { reason: string; exitCode: number }): Promise<void> => {
    if (reason === 'clean-exit') return;
    deps.log(`window crashed: ${reason} (${exitCode})`);
    crashes = [...crashes.filter((t) => now() - t < WITHIN_MS), now()];
    if (crashes.length >= CRASHES) {
      crashes = [];
      deps.log('window keeps crashing: asking what to do');
      if (!(await deps.ask())) return deps.quit();
    }
    deps.reload();
  };
}
