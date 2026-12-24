import { existsSync } from 'node:fs';
import type { DeviceWatcher } from '../devices/watcher';

const LOOKS = 3;
const BETWEEN_MS = 1500;

/**
 * A read or write error doesn't say whether the card was pulled out or is failing. Look again,
 * a few times as the system can be slow to notice: true once the volume isn't where it was.
 */
export async function cardGone(
  watcher: Pick<DeviceWatcher, 'pollAfresh' | 'allVolumes'>,
  volumeId: string,
  mountPoint: string,
  wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
): Promise<boolean> {
  for (let look = 0; look < LOOKS; look++) {
    if (look) await wait(BETWEEN_MS);
    await watcher.pollAfresh();
    const volume = watcher.allVolumes().find((v) => v.id === volumeId);
    if (volume?.mountPoint !== mountPoint || !existsSync(mountPoint)) return true;
  }
  return false;
}
