import { existsSync, renameSync, rmSync } from 'node:fs';

/**
 * Shift `main.log` → `main.1.log` → … → `main.<keep-1>.log`, dropping the oldest, so at most
 * `keep` files exist (PLAN §3.3: 5 x 2 MB). Synchronous because electron-log requires it.
 */
export function rotateLogs(path: string, keep: number): void {
  const numbered = (n: number) => path.replace(/(\.log)?$/, `.${n}$1`);
  const oldest = numbered(keep - 1);
  if (existsSync(oldest)) rmSync(oldest, { force: true });
  for (let n = keep - 2; n >= 1; n--) {
    const from = numbered(n);
    if (existsSync(from)) renameSync(from, numbered(n + 1));
  }
  if (existsSync(path)) renameSync(path, numbered(1));
}
