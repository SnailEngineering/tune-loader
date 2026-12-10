import { statfs } from 'node:fs/promises';
import type {
  CardContentsView,
  CardSelectionView,
  CardView,
  SelectionInput,
  SyncEvent,
  SyncOutcome,
  SyncProgressView,
  SyncStatusView,
} from '@shared/ipc';
import { selectionKey, type CardManifest } from '@shared/schemas/manifest';
import type { CardStore } from '../cards/cardStore';
import type { ContentSource } from '../sources/contentSource';
import { CardLostError, runSync } from '../sync/engine';
import { preset } from '../sync/presets';

/**
 * Card contents and the one running sync (PLAN Phase 3). Owns all manifest writes while a sync
 * runs, so selection edits and eject are refused until it finishes.
 */

export class SyncBusyError extends Error {
  constructor() {
    super('A sync is running on this card');
    this.name = 'SyncBusyError';
  }
}

export interface SyncControllerDeps {
  cards: CardStore;
  stagingRoot: string;
  push: (event: SyncEvent) => void;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  player: () => { preset: string; bitrate: number };
  toError: (err: unknown) => Extract<SyncOutcome, { status: 'error' }>['error'];
  /** Dev/test only: slow each card write down so tests can pull the card mid-file. */
  copyDelayMs?: number;
}

export class SyncController {
  private running: { volumeId: string; abort: AbortController } | null = null;
  private progress: SyncProgressView | null = null;
  private lost: { cardId: string; name: string } | null = null;
  private lostListeners: (() => void)[] = [];

  constructor(private readonly deps: SyncControllerDeps) {}

  status(): SyncStatusView {
    return { running: !!this.running, progress: this.progress, waitingFor: this.lost };
  }

  /** The card a sync lost, if it should resume when that card comes back. */
  waitingFor(): string | null {
    return this.lost?.cardId ?? null;
  }

  /** Stop waiting for a pulled card (the kid gave up, or picked another card). */
  forgetLost(): void {
    this.lost = null;
  }

  onLost(listener: () => void): void {
    this.lostListeners.push(listener);
  }

  isRunning(volumeId?: string): boolean {
    return !!this.running && (!volumeId || this.running.volumeId === volumeId);
  }

  private async manifest(card: CardView): Promise<CardManifest> {
    const read = await this.deps.cards.read(card.mountPoint);
    if (!read) throw new Error('This card has no Tune Loader manifest');
    return read.manifest;
  }

  async contents(card: CardView, m?: CardManifest): Promise<CardContentsView> {
    const manifest = m ?? (await this.manifest(card));
    const counts = new Map<string, number>();
    for (const f of manifest.files)
      for (const k of f.ownedBy) counts.set(k, (counts.get(k) ?? 0) + 1);
    const selections: CardSelectionView[] = manifest.selections.map((s) => {
      const key = selectionKey(s);
      const filesOnCard = counts.get(key) ?? 0;
      const unavailable = !!s.unavailableSince;
      const pending = s.remove ? 'remove' : !unavailable && filesOnCard === 0 ? 'add' : null;
      return { key, type: s.type, id: s.id, name: s.name, filesOnCard, pending, unavailable };
    });
    const fs = await statfs(card.mountPoint).catch(() => null);
    const lastWrite = manifest.files.reduce<string | null>(
      (a, f) => (!a || f.writtenAt > a ? f.writtenAt : a),
      null,
    );
    return {
      cardId: manifest.cardId,
      volumeId: card.volumeId,
      selections,
      ourBytes: manifest.files.reduce((n, f) => n + f.size, 0),
      freeBytes: fs
        ? Math.min(Number(fs.bavail) * Number(fs.bsize), card.sizeBytes)
        : card.freeBytes,
      sizeBytes: card.sizeBytes,
      pendingChanges: selections.filter((s) => s.pending).length,
      lastSyncAt: lastWrite,
      interrupted: !!manifest.inProgress,
    };
  }

  async setSelection(
    card: CardView,
    serverId: string,
    input: SelectionInput,
  ): Promise<CardContentsView> {
    if (this.isRunning(card.volumeId)) throw new SyncBusyError();
    const manifest = await this.manifest(card);
    const key = selectionKey({ source: 'jellyfin', serverId, type: input.type, id: input.id });
    const owned = manifest.files.some((f) => f.ownedBy.includes(key));
    const existing = manifest.selections.find((s) => selectionKey(s) === key);
    let selections = manifest.selections;
    if (input.on) {
      selections = existing
        ? selections.map((s) => (s === existing ? { ...s, remove: undefined } : s))
        : [
            ...selections,
            {
              source: 'jellyfin',
              serverId,
              type: input.type,
              id: input.id,
              name: input.name.slice(0, 200),
              addedAt: new Date().toISOString(),
            },
          ];
    } else if (existing) {
      selections = owned
        ? selections.map((s) => (s === existing ? { ...s, remove: true } : s))
        : selections.filter((s) => s !== existing);
    }
    const saved = await this.deps.cards.save(card.mountPoint, { ...manifest, selections });
    return this.contents(card, saved);
  }

  /** Start loading the card in the background; events go through `push`. */
  start(card: CardView, source: ContentSource): void {
    if (this.running) throw new SyncBusyError();
    const abort = new AbortController();
    this.running = { volumeId: card.volumeId, abort };
    this.lost = null;
    this.progress = { phase: 'preparing', filesDone: 0, filesTotal: 0 };
    const { push, log } = this.deps;
    const player = this.deps.player();
    void (async () => {
      let outcome: SyncOutcome;
      try {
        const manifest = await this.manifest(card);
        const result = await runSync(manifest, {
          source,
          cards: this.deps.cards,
          mount: card.mountPoint,
          stagingRoot: this.deps.stagingRoot,
          preset: preset(manifest.layout.preset),
          bitrate: player.bitrate,
          signal: abort.signal,
          log: (level, message) => log(level, `sync: ${message}`),
          copyDelayMs: this.deps.copyDelayMs,
          onProgress: (p) => {
            this.progress = {
              phase: p.phase,
              filesDone: p.filesDone,
              filesTotal: p.filesTotal,
              current: p.current,
            };
            push({ type: 'progress', progress: this.progress });
          },
        });
        outcome =
          result.status === 'too-big'
            ? { status: 'too-big', shortByBytes: result.shortBy }
            : {
                status: result.status,
                added: result.added,
                removed: result.removed,
                failed: result.failed.map(({ title, album }) => ({ title, album })),
              };
        if (result.status !== 'too-big' && result.failed.length) {
          log(
            'warn',
            `sync: ${result.failed.length} failed: ${result.failed.map((f) => `${f.title} (${f.reason})`).join('; ')}`,
          );
        }
      } catch (err) {
        if (err instanceof CardLostError) {
          log('warn', err.message);
          outcome = { status: 'card-lost' };
          if (card.cardId) this.lost = { cardId: card.cardId, name: card.owner?.name ?? '' };
        } else {
          log(
            'error',
            `sync failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
          );
          outcome = { status: 'error', error: this.deps.toError(err) };
        }
      } finally {
        this.running = null;
        this.progress = null;
      }
      log('info', `sync finished: ${outcome.status}`);
      push({ type: 'finished', outcome });
      if (this.lost) for (const l of this.lostListeners) l();
    })();
  }

  cancel(): void {
    this.lost = null;
    this.running?.abort.abort();
  }
}
