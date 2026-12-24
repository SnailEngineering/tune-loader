import { readdir, realpath } from 'node:fs/promises';
import type { SettingsStore } from '../storage/settingsStore';
import { isInside } from './safety';
import type { VolumeInfo } from './types';

/**
 * Which volumes hold, or might hold, a music folder: those are the family's own drives and are
 * never used as cards. Anything doubtful counts against the volume.
 */

export type HoldsMusic = 'yes' | 'no' | 'unknown';

/** A folder source, and what we remember about where it is. */
export interface FolderRef {
  id: string;
  path: string;
  /** The volume it is on; null: on none we list; missing: never worked out. */
  onVolume?: string | null;
}

export interface MusicDrivesDeps {
  sources: () => FolderRef[];
  remember: (source: FolderRef, onVolume: string | null) => Promise<void>;
  log?: (level: 'warn', message: string) => void;
  /** For tests. */
  reach?: (path: string) => Promise<string | null>;
  now?: () => number;
  timeoutMs?: number;
}

/** A hung network drive holds things up this long, once. */
const TIMEOUT_MS = 3000;
/** Not more often: listing a network share keeps its disks awake. */
const RETRY_MS = 10_000;
/** An adapter can skip a volume for one poll, so "on no volume" needs a second look. */
const CONFIRM_MS = 2000;

/** The real path of a folder that has something in it; null if it can't be reached. */
async function reachable(path: string): Promise<string | null> {
  try {
    const real = await realpath(path);
    // An unplugged drive can leave an empty mount point behind.
    return (await readdir(real)).length ? real : null;
  } catch {
    return null;
  }
}

// Names differing only in case or accent spelling count as the same: the safe direction.
const spelled = (path: string) => path.normalize('NFC').toLowerCase();
const inside = (parent: string, child: string) => isInside(spelled(parent), spelled(child));
const overlaps = (a: string, b: string) => inside(a, b) || inside(b, a);

/** What one look at the disks found. */
interface Look {
  sources: FolderRef[];
  /** Source ID → its real path, or null when out of reach. */
  reals: Map<string, string | null>;
  /** Mount point → its real path. */
  mounts: Map<string, string>;
}

function answer(volume: VolumeInfo, { sources, reals, mounts }: Look): HoldsMusic {
  const mount = volume.mountPoint;
  let result: HoldsMusic = 'no';
  for (const source of sources) {
    if (source.onVolume && source.onVolume === volume.volumeUuid) return 'yes';
    const real = reals.get(source.id);
    if (mount && overlaps(mount, source.path)) return 'yes';
    if (mount && real && overlaps(mounts.get(mount) ?? mount, real)) return 'yes';
    if (!real && source.onVolume === undefined) result = 'unknown';
  }
  return result;
}

export class MusicDrives {
  /** One check in flight per source: a hung one keeps a thread until the drive answers. */
  private readonly pending = new Map<string, { work: Promise<string | null>; late: boolean }>();
  /** Sources seen on no volume once, and when. */
  private readonly unlisted = new Map<string, number>();
  private cache: { key: string; at: number; look: Look } | null = null;

  constructor(private readonly deps: MusicDrivesDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async probe(path: string): Promise<string | null> {
    let running = this.pending.get(path);
    if (!running) {
      const work = (this.deps.reach ?? reachable)(path).finally(() => this.pending.delete(path));
      running = { work, late: false };
      this.pending.set(path, running);
    }
    if (running.late) return null;
    let timer: NodeJS.Timeout | undefined;
    const slot = running;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        slot.late = true;
        resolve(null);
      }, this.deps.timeoutMs ?? TIMEOUT_MS);
    });
    try {
      return await Promise.race([running.work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Keep `onVolume` up to date while the source can be reached. */
  private async record(
    source: FolderRef,
    real: string,
    volumes: VolumeInfo[],
    mounts: Map<string, string>,
  ): Promise<void> {
    const at = (v: VolumeInfo) => mounts.get(v.mountPoint!)!;
    const holding = volumes
      .filter((v) => v.mountPoint && inside(at(v), real))
      .sort((a, b) => at(b).length - at(a).length)[0];
    const key = `${source.id}\0${source.path}`;
    let found: string | null = null;
    // The system volume is never a card, so it counts as none.
    if (holding && !holding.hostsSystem) {
      this.unlisted.delete(key);
      if (!holding.volumeUuid) return;
      found = holding.volumeUuid;
    } else if (source.onVolume === undefined) {
      const since = this.unlisted.get(key);
      if (since === undefined) this.unlisted.set(key, this.now());
      if (since === undefined || this.now() - since < CONFIRM_MS) return;
    }
    this.unlisted.delete(key);
    // A remembered ID only gives way to another: a leftover folder at an unplugged drive's
    // mount point looks like "on no volume". Changing the source's path clears it.
    if (found === source.onVolume || (found === null && source.onVolume)) return;
    source.onVolume = found;
    await this.deps
      .remember(source, found)
      .catch((err: unknown) =>
        this.deps.log?.('warn', `could not save where a music folder is: ${String(err)}`),
      );
  }

  private async look(volumes: VolumeInfo[]): Promise<Look> {
    const sources = this.deps.sources();
    const mounts = new Map<string, string>();
    const reals = new Map<string, string | null>();
    if (sources.length) {
      for (const { mountPoint } of volumes)
        if (mountPoint) mounts.set(mountPoint, await realpath(mountPoint).catch(() => mountPoint));
      await Promise.all(
        sources.map(async (source) => {
          const real = await this.probe(source.path);
          reals.set(source.id, real);
          if (real) await this.record(source, real, volumes, mounts);
          else this.unlisted.delete(`${source.id}\0${source.path}`);
        }),
      );
    }
    return { sources, reals, mounts };
  }

  /** For listing cards: looks again only when something changed, or to retry. */
  async check(volumes: VolumeInfo[]): Promise<(volume: VolumeInfo) => HoldsMusic> {
    const key = JSON.stringify([
      this.deps.sources(),
      volumes.map((v) => [v.id, v.volumeUuid, v.mountPoint]),
    ]);
    let cached = this.cache;
    if (!cached || cached.key !== key || this.stale(cached)) {
      const at = this.now();
      cached = { key, at, look: await this.look(volumes) };
      this.cache = cached;
    }
    const { look } = cached;
    return (volume) => answer(volume, look);
  }

  private stale({ at, look }: { at: number; look: Look }): boolean {
    const age = this.now() - at;
    if (this.unlisted.size && age >= CONFIRM_MS) return true;
    return [...look.reals.values()].includes(null) && age >= RETRY_MS;
  }

  /** Look now, for anything about to change a card. */
  async fresh(volume: VolumeInfo, volumes: VolumeInfo[]): Promise<HoldsMusic> {
    const all = volumes.some((v) => v.id === volume.id) ? volumes : [...volumes, volume];
    return answer(volume, await this.look(all));
  }

  /** Is the folder at `path` on this volume (or the volume inside it)? */
  async holds(path: string, volume: VolumeInfo): Promise<boolean> {
    const mount = volume.mountPoint;
    if (!mount) return false;
    const real = await this.probe(path);
    return (
      overlaps(mount, path) || (!!real && overlaps(await realpath(mount).catch(() => mount), real))
    );
  }
}

/** The folder sources in settings, and where their `onVolume` is kept. */
export function musicDriveSettings(
  settings: SettingsStore,
): Pick<MusicDrivesDeps, 'sources' | 'remember'> {
  return {
    sources: () => settings.get().sources.filter((s) => s.kind === 'folder'),
    remember: async (source, onVolume) => {
      await settings.update((draft) => {
        draft.sources = draft.sources.map((s) =>
          s.kind === 'folder' && s.id === source.id && s.path === source.path
            ? { ...s, onVolume }
            : s,
        );
      });
    },
  };
}
