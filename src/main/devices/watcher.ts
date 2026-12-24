import { statfs } from 'node:fs/promises';
import type { CardProblem, CardView } from '@shared/ipc';
import type { CardManifest } from '@shared/schemas/manifest';
import type { Inspection } from '../cards/cardStore';
import { classifyVolume, type SafetyContext } from './safety';
import type { DeviceProvider, VolumeInfo } from './types';

/**
 * Polls the OS adapter (PLAN §3.5), classifies volumes (§3.6), reads card manifests and emits
 * the card list whenever it changes. Removable volumes that fail only "soft" rules (wrong
 * filesystem, read-only, too big) are included with `problems` so the UI can explain them, as
 * are cards whose list can't be used.
 */

const LIST_PROBLEM: Partial<Record<Inspection['state'], CardProblem>> = {
  newer: 'newer-list',
  damaged: 'damaged-list',
  unreadable: 'unreadable',
};

const HINT_PROBLEMS = new Set([
  'unsupported-fs',
  'read-only',
  'too-big',
  'holds-music',
  'music-unknown',
]);

export interface WatcherDeps {
  provider: DeviceProvider;
  safety: (volumes: VolumeInfo[]) => SafetyContext | Promise<SafetyContext>;
  inspect: (mount: string) => Promise<Inspection>;
  matchProfile: (owner: CardManifest['owner']) => string | null;
  restorable?: (
    mount: string,
    volume: VolumeInfo,
    found: Inspection,
  ) => Promise<CardView['restorable']>;
  freeBytes?: (mount: string, volume: VolumeInfo) => Promise<number>;
  intervalMs?: number;
  onChange: (cards: CardView[]) => void;
  onError?: (err: unknown) => void;
}

async function defaultFree(mount: string, volume: VolumeInfo): Promise<number> {
  const fs = await statfs(mount);
  return Math.min(Number(fs.bavail) * Number(fs.bsize), volume.sizeBytes);
}

export class DeviceWatcher {
  private timer: NodeJS.Timeout | null = null;
  private last = '';
  private current: CardView[] = [];
  private volumes = new Map<string, VolumeInfo>();
  private listed: VolumeInfo[] = [];
  /** Looking for a copy reads them all: once per card and state. */
  private readonly copies = new Map<string, { state: string; value: CardView['restorable'] }>();
  private polling: Promise<CardView[]> | null = null;

  constructor(private readonly deps: WatcherDeps) {}

  cards(): CardView[] {
    return this.current;
  }

  volume(volumeId: string): VolumeInfo | undefined {
    return this.volumes.get(volumeId);
  }

  /** Every volume in the last listing, cards or not. */
  allVolumes(): VolumeInfo[] {
    return this.listed;
  }

  start(): void {
    if (this.timer) return;
    const tick = () => {
      void this.poll().finally(() => {
        if (this.timer) this.timer = setTimeout(tick, this.deps.intervalMs ?? 2000);
      });
    };
    this.timer = setTimeout(tick, 0);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Poll now (coalesced with an in-flight poll). Emits onChange only when something changed. */
  poll(): Promise<CardView[]> {
    this.polling ??= this.doPoll().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  /** Poll after a change of ours: one already under way may have started before it. */
  async pollAfresh(): Promise<CardView[]> {
    await this.polling;
    return this.poll();
  }

  /** Do something to a card that must not look like it coming out: polls wait until it is done. */
  async hold(work: () => Promise<void>): Promise<void> {
    while (this.polling) await this.polling;
    // Not before `polling` is set, or a poll could still slip in.
    const done = Promise.resolve().then(work);
    this.polling = done
      .then(
        () => this.current,
        () => this.current,
      )
      .finally(() => {
        this.polling = null;
      });
    await done;
  }

  private async restorable(
    v: VolumeInfo,
    mount: string,
    found: Inspection | null,
  ): Promise<CardView['restorable']> {
    if (found?.state !== 'none' && found?.state !== 'damaged') {
      this.copies.delete(v.id);
      return null;
    }
    const known = this.copies.get(v.id);
    if (known?.state === found.state) return known.value;
    const value =
      (await this.deps.restorable?.(mount, v, found).catch((err: unknown) => {
        this.deps.onError?.(err);
        return null;
      })) ?? null;
    this.copies.set(v.id, { state: found.state, value });
    return value;
  }

  private async doPoll(): Promise<CardView[]> {
    try {
      const volumes = await this.deps.provider.list();
      this.listed = volumes;
      const ctx = await this.deps.safety(volumes);
      const cards: CardView[] = [];
      const seen = new Map<string, VolumeInfo>();
      for (const v of volumes) {
        const { eligible, reasons } = classifyVolume(v, ctx);
        // An unmounted card is shown (with an "Open card" button) only if we can mount it.
        const canMount = !!this.deps.provider.mount;
        const hintOnly =
          !eligible &&
          v.removable &&
          !v.hostsSystem &&
          !v.virtual &&
          reasons.every((r) => HINT_PROBLEMS.has(r) || (r === 'not-mounted' && canMount));
        if (!eligible && !hintOnly) continue;
        if (!v.mountPoint) {
          seen.set(v.id, v);
          cards.push({
            volumeId: v.id,
            label: v.label,
            mountPoint: '',
            fsType: v.fsType,
            sizeBytes: v.sizeBytes,
            freeBytes: 0,
            cardId: null,
            owner: null,
            localProfileId: null,
            problems: reasons,
            restorable: null,
          });
          continue;
        }
        seen.set(v.id, v);
        const found: Inspection | null = eligible
          ? await this.deps.inspect(v.mountPoint).catch(() => ({ state: 'unreadable' }) as const)
          : null;
        const manifest = found?.state === 'ok' ? found.manifest : null;
        const listProblem = found && LIST_PROBLEM[found.state];
        const free = await (this.deps.freeBytes ?? defaultFree)(v.mountPoint, v).catch(() => 0);
        cards.push({
          volumeId: v.id,
          label: v.label,
          mountPoint: v.mountPoint,
          fsType: v.fsType,
          sizeBytes: v.sizeBytes,
          freeBytes: free,
          cardId: manifest?.cardId ?? null,
          owner: manifest
            ? {
                profileId: manifest.owner.profileId,
                name: manifest.owner.name,
                avatar: manifest.owner.avatar,
                color: manifest.owner.color,
              }
            : null,
          localProfileId: manifest ? this.deps.matchProfile(manifest.owner) : null,
          problems: eligible ? (listProblem ? [listProblem] : []) : reasons,
          restorable: await this.restorable(v, v.mountPoint, found),
        });
      }
      cards.sort((a, b) => a.label.localeCompare(b.label) || a.volumeId.localeCompare(b.volumeId));
      for (const id of this.copies.keys()) if (!seen.has(id)) this.copies.delete(id);
      this.volumes = seen;
      this.current = cards;
      // Free space changes constantly during a sync; only membership/identity drive events.
      const key = JSON.stringify(
        cards.map((c) => [
          c.volumeId,
          c.mountPoint,
          c.cardId,
          c.owner?.profileId,
          c.localProfileId,
          c.problems,
          c.restorable,
        ]),
      );
      if (key !== this.last) {
        this.deps.onChange(cards);
        this.last = key; // only once it has been heard: a listener that fails hears it again
      }
      return cards;
    } catch (err) {
      this.deps.onError?.(err);
      return this.current;
    }
  }
}
