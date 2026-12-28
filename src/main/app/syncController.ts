import { statfs } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type {
  CardContentsView,
  CardSelectionView,
  CardView,
  OtherStuffView,
  SelectionInput,
  SyncEvent,
  SyncOutcome,
  SyncProgressView,
  SyncStatusView,
  LastLoad,
} from '@shared/ipc';
import type { Track } from '@shared/library';
import type { SourceKind } from '@shared/schemas/common';
import { selectionKey, type CardManifest, type ManifestSelection } from '@shared/schemas/manifest';
import { CardSwappedError, type CardStore } from '../cards/cardStore';
import { removeOtherStuff, scanOtherStuff, type OtherScan } from '../cards/otherStuff';
import { onward } from './progress';
import { NetError } from '../net/errors';
import { unlessAborted } from '../net/idle';
import type { ContentSource } from '../sources/contentSource';
import { neededBytes, overBy, pendingBytes, roomLeft, selectionBytes } from '../sync/budget';
import { cardError, CardLostError, runSync, type SyncResult } from '../sync/engine';
import { checkedPick, contentOf, pickState } from '../sync/picks';
import { pickSizes } from '../sync/pickSizes';
import { pickTracks } from '../sync/pickTracks';
import { preset } from '../sync/presets';
import type { FindCover } from '../sync/stage';

/** What a pick holds now, as its source tells it. */
export interface CheckedPick {
  tracks: Track[];
  /** Its new name, after a rename. */
  name?: string;
  maxTranscode?: number;
}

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

/** The picked "other stuff" item is not in the latest scan (rescan and try again). */
export class NotInScanError extends Error {
  constructor() {
    super('That is not on the card any more');
    this.name = 'NotInScanError';
  }
}

/** The pick would not fit on the card (PLAN §4.2: impossible to add past capacity). */
export class CardFullError extends Error {
  constructor(readonly shortBy: number) {
    super(`That would not fit on the card (${shortBy} bytes over)`);
    this.name = 'CardFullError';
  }
}

export interface SyncControllerDeps {
  cards: CardStore;
  stagingRoot: string;
  push: (event: SyncEvent) => void;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  player: () => { preset: string; bitrate: number };
  findCover?: FindCover;
  toError: (err: unknown) => Extract<SyncOutcome, { status: 'error' }>['error'];
  /** Dev/test only: slow each card write down so tests can pull the card mid-file. */
  copyDelayMs?: number;
  /** After a card error: whether the card has gone, as opposed to failing where it is. */
  cardGone?: (volumeId: string, mountPoint: string) => Promise<boolean>;
  /** Make the computer read this card afresh; false if it couldn't (see `SyncDeps.forget`). */
  forget?: (volumeId: string) => Promise<boolean>;
  /** Keep the computer from sleeping; the returned function lets it again. */
  keepAwake?: () => () => void;
}

/** Resumes in a row that copy nothing before a card that comes and goes is called failing. */
const EMPTY_RESUMES = 3;
/** Songs that failed already would only fail again: don't keep asking about those. */
function worthLoading(
  selections: CardSelectionView[],
  otherRemovals: number,
): CardContentsView['worthLoading'] {
  const waiting = selections.flatMap((s) =>
    s.pending && (s.pending === 'remove' || !s.failedSongs) ? [s.pending] : [],
  );
  const off = otherRemovals > 0 || waiting.includes('remove');
  const on = waiting.includes('add') || waiting.includes('finish');
  // A pick that changed may gain songs, lose them, or both.
  if (waiting.includes('update') || (on && off)) return 'both';
  return on ? 'additions' : off ? 'removals' : null;
}

/** A server's answer, or a refusal of our own: not something a pulled card causes. */
const notTheCard = (err: unknown) =>
  err instanceof NetError || (err instanceof Error && 'appError' in err);

/** Goes one load has at a card that errors but is still there: a nudged card is back at once. */
const STAYED_RETRIES = 3;

export class SyncController {
  private running: { volumeId: string; abort: AbortController } | null = null;
  private progress: SyncProgressView | null = null;
  /** How far the load waiting for its card had got, and what it had done. */
  private reached: { progress: SyncProgressView; added: number; removed: number } | null = null;
  private lost: { cardId: string; name: string } | null = null;
  private emptyResumes = 0;
  private done: Promise<void> = Promise.resolve();
  private lostListeners: (() => void)[] = [];
  private finishedListeners: ((outcome: SyncOutcome, card: CardView) => void)[] = [];
  private last: LastLoad | null = null;
  /** Per card, songs written that nobody has read back yet (a load may be cut short). */
  private unchecked = new Map<string, Map<string, string>>();
  /** The latest "other stuff" scan per card: removals only touch files it saw (PLAN §3.6 a). */
  private otherScans = new Map<string, OtherScan>();
  /** Picks change the manifest one at a time: two quick taps must not undo each other. */
  private edits: Promise<unknown> = Promise.resolve();
  /** Whether a load for the active kid can reach a pick's source. Set by the app. */
  inUse: (s: ManifestSelection) => boolean = () => true;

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

  lastLoad(): LastLoad | null {
    return this.last;
  }

  /** How the last load ended has been shown. */
  sawLast(): void {
    if (this.last) this.last = { ...this.last, missedOn: undefined };
  }

  /** How each load ended, before the screen hears of it. */
  onFinished(listener: (outcome: SyncOutcome, card: CardView) => void): void {
    this.finishedListeners.push(listener);
  }

  onLost(listener: () => void): void {
    this.lostListeners.push(listener);
  }

  /** Resolves when no load is running. */
  stopped(): Promise<void> {
    return this.done;
  }

  isRunning(volumeId?: string): boolean {
    return !!this.running && (!volumeId || this.running.volumeId === volumeId);
  }

  /** Run after earlier picks. Refused once a sync runs; a sync waits for picks made before it. */
  private async edit<T>(card: CardView, change: () => Promise<T>): Promise<T> {
    if (this.isRunning(card.volumeId)) throw new SyncBusyError();
    const mine = this.edits.then(change);
    this.edits = mine.catch(() => undefined);
    return mine;
  }

  private async manifest(card: CardView): Promise<CardManifest> {
    const read = await this.deps.cards.read(card.mountPoint);
    if (!read) throw new Error('This card has no Tune Loader manifest');
    return read.manifest;
  }

  private async space(card: CardView): Promise<{ freeBytes: number; cluster: number }> {
    const fs = await statfs(card.mountPoint).catch(() => null);
    return fs
      ? {
          freeBytes: Math.min(Number(fs.bavail) * Number(fs.bsize), card.sizeBytes),
          cluster: Number(fs.bsize) || 32768,
        }
      : { freeBytes: card.freeBytes, cluster: 32768 };
  }

  /** Bytes the next load frees by taking "other stuff" off, as far as the latest scan knows. */
  private otherFreeing(manifest: CardManifest): number {
    const removing = new Set(manifest.removeOther ?? []);
    return (this.otherScans.get(manifest.cardId)?.items ?? [])
      .filter((i) => removing.has(i.path))
      .reduce((n, i) => n + i.bytes, 0);
  }

  /** What a new pick holds and adds; refuses with CardFullError if it won't fit. */
  private async budget(
    card: CardView,
    manifest: CardManifest,
    source: ContentSource,
    input: SelectionInput,
  ): Promise<Pick<ManifestSelection, 'content' | 'estimatedBytes'>> {
    const tracks = await pickTracks(source, input);
    const space = await this.space(card);
    const player = this.deps.player();
    const bytes = selectionBytes(tracks, manifest, {
      preset: preset(manifest.layout.preset),
      bitrate: player.bitrate,
      maxTranscode: source.maxTranscodeBitrate,
      cluster: space.cluster,
    });
    const { freeing } = pendingBytes(manifest, this.inUse);
    const over = overBy(
      {
        adding: neededBytes(manifest, { ...input, bytes }, this.inUse),
        freeing: freeing + this.otherFreeing(manifest),
      },
      { freeBytes: space.freeBytes, sizeBytes: card.sizeBytes },
    );
    if (over > 0) throw new CardFullError(over);
    return { content: contentOf(tracks.map((t) => t.id)), estimatedBytes: bytes };
  }

  async contents(card: CardView, m?: CardManifest): Promise<CardContentsView> {
    const manifest = m ?? (await this.manifest(card));
    const counts = new Map<string, number>();
    for (const f of manifest.files)
      for (const k of f.ownedBy) counts.set(k, (counts.get(k) ?? 0) + 1);
    const albumOf = new Map(manifest.files.map((f) => [f.itemId, f.albumId]));
    const sizes = pickSizes(manifest, this.inUse);
    const selections: CardSelectionView[] = manifest.selections.map((s) => {
      const key = selectionKey(s);
      const filesOnCard = counts.get(key) ?? 0;
      const unavailable = !!s.unavailableSince;
      // No load can reach other music, except to take it off.
      const unused = !this.inUse(s);
      const state = pickState(s, filesOnCard);
      return {
        key,
        type: s.type,
        id: s.id,
        name: s.name,
        albumId: s.albumId ?? (s.type === 'Audio' ? albumOf.get(s.id) : undefined),
        filesOnCard,
        pending: unused && state !== 'remove' ? null : state,
        unused,
        songs: s.content?.songs,
        size: sizes.get(key),
        failedSongs: s.failedSongs,
        unavailable,
      };
    });
    const space = await this.space(card);
    const pending = pendingBytes(manifest, this.inUse);
    const removeOther = manifest.removeOther ?? [];
    const lastWrite = manifest.files.reduce<string | null>(
      (a, f) => (!a || f.writtenAt > a ? f.writtenAt : a),
      null,
    );
    return {
      cardId: manifest.cardId,
      volumeId: card.volumeId,
      selections,
      ourBytes: manifest.files.reduce((n, f) => n + f.size, 0),
      roomBytes: Math.floor(
        roomLeft(
          { adding: pending.adding, freeing: pending.freeing + this.otherFreeing(manifest) },
          { freeBytes: space.freeBytes, sizeBytes: card.sizeBytes },
        ),
      ),
      sizeBytes: card.sizeBytes,
      pendingAddBytes: pending.adding,
      pendingChanges: selections.filter((s) => s.pending).length + removeOther.length,
      worthLoading: worthLoading(selections, removeOther.length),
      lastSyncAt: lastWrite,
      interrupted: !!manifest.inProgress,
    };
  }

  /** `guard` refuses a card that must not be changed; checked in turn, so taps keep their order. */
  setSelection(
    card: CardView,
    from: { source: SourceKind; serverId: string },
    input: SelectionInput,
    source?: ContentSource,
    guard?: () => Promise<void>,
  ): Promise<CardContentsView> {
    return this.edit(card, async () => {
      await guard?.();
      return this.changeSelection(card, from, input, source);
    });
  }

  private async changeSelection(
    card: CardView,
    from: { source: SourceKind; serverId: string },
    input: SelectionInput,
    source?: ContentSource,
  ): Promise<CardContentsView> {
    const manifest = await this.manifest(card);
    const wanted = selectionKey({ ...from, type: input.type, id: input.id });
    // Things from a source the kid used before can still be taken off (or kept).
    const existing =
      manifest.selections.find((s) => selectionKey(s) === wanted) ??
      manifest.selections.find((s) => s.type === input.type && s.id === input.id);
    const key = existing ? selectionKey(existing) : wanted;
    const owned = manifest.files.some((f) => f.ownedBy.includes(key));
    let selections = manifest.selections;
    if (input.on) {
      let sized: Pick<ManifestSelection, 'content' | 'estimatedBytes'> = {};
      if (!existing && source) {
        try {
          sized = await this.budget(card, manifest, source, input);
        } catch (err) {
          if (err instanceof CardFullError) throw err;
          // Can't size it right now (server hiccup): allow the pick; the sync re-checks space.
          this.deps.log('warn', `could not size ${input.type} ${input.id}: ${String(err)}`);
        }
      }
      selections = existing
        ? selections.map((s) => (s === existing ? { ...s, remove: undefined } : s))
        : [
            ...selections,
            {
              ...from,
              type: input.type,
              id: input.id,
              name: input.name.slice(0, 200),
              albumId: input.type === 'Audio' ? input.albumId : undefined,
              addedAt: new Date().toISOString(),
              ...sized,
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

  /** The picks on the card. */
  async picks(card: CardView): Promise<ManifestSelection[]> {
    return (await this.manifest(card)).selections;
  }

  /** Note what picks hold now, by selection key. Writes only if something changed. */
  updatePicks(
    card: CardView,
    checked: Map<string, CheckedPick>,
    guard?: () => Promise<void>,
  ): Promise<CardContentsView> {
    return this.edit(card, async () => {
      await guard?.();
      const manifest = await this.manifest(card);
      if (manifest.cardId !== card.cardId) throw new CardSwappedError();
      const { cluster } = await this.space(card);
      let changed = false;
      const selections = manifest.selections.map((s) => {
        const key = selectionKey(s);
        const now = checked.get(key);
        if (!now || s.remove) return s;
        const owned = manifest.files.filter((f) => f.ownedBy.includes(key)).map((f) => f.itemId);
        let next = checkedPick(
          s,
          now.tracks.map((t) => t.id),
          new Set(owned),
        );
        if (next !== s) {
          const done = next.loaded === next.content!.hash;
          next.estimatedBytes = done
            ? undefined
            : selectionBytes(now.tracks, manifest, {
                preset: preset(manifest.layout.preset),
                bitrate: this.deps.player().bitrate,
                maxTranscode: now.maxTranscode,
                cluster,
              });
        }
        if (now.name && now.name !== s.name) next = { ...next, name: now.name };
        changed ||= next !== s;
        return next;
      });
      if (!changed) return this.contents(card, manifest);
      const saved = await this.deps.cards.save(card.mountPoint, { ...manifest, selections });
      return this.contents(card, saved);
    });
  }

  /**
   * Make the card another kid's. Only its list is written. Picks with songs on it are marked to
   * keep them all, as the new kid may not see every one, and nothing stays marked to come off.
   */
  changeOwner(
    card: CardView,
    owner: CardManifest['owner'],
    server: CardManifest['servers'][number],
    guard?: () => Promise<void>,
  ): Promise<void> {
    return this.edit(card, async () => {
      await guard?.();
      const manifest = await this.manifest(card);
      if (manifest.cardId !== card.cardId) throw new CardSwappedError();
      const owned = new Set(manifest.files.flatMap((f) => f.ownedBy));
      const known = manifest.servers.some((s) => s.source === server.source && s.id === server.id);
      await this.deps.cards.save(card.mountPoint, {
        ...manifest,
        owner,
        servers: known ? manifest.servers : [...manifest.servers, server],
        selections: manifest.selections.map((s) => ({
          ...s,
          keepSongs: owned.has(selectionKey(s)) || undefined,
          remove: undefined,
          unavailableSince: undefined,
          failedSongs: undefined,
        })),
        removeOther: undefined,
      });
    });
  }

  /** Update how the card shows its owner, if it still has the same one. */
  showOwner(
    card: CardView,
    look: Pick<CardManifest['owner'], 'profileId' | 'name' | 'avatar' | 'color'>,
    guard?: () => Promise<void>,
  ): Promise<void> {
    return this.edit(card, async () => {
      await guard?.();
      const manifest = await this.manifest(card);
      if (manifest.cardId !== card.cardId) throw new CardSwappedError();
      if (manifest.owner.profileId !== look.profileId) return;
      await this.deps.cards.save(card.mountPoint, {
        ...manifest,
        owner: { ...manifest.owner, ...look },
      });
    });
  }

  private otherView(scan: OtherScan, manifest: CardManifest): OtherStuffView[] {
    const removing = new Set(manifest.removeOther ?? []);
    return scan.items.map((i) => ({ ...i, removing: removing.has(i.path) }));
  }

  /** Scan the card for things Tune Loader didn't write. */
  async otherStuff(card: CardView): Promise<OtherStuffView[]> {
    const manifest = await this.manifest(card);
    const scan = await scanOtherStuff(card.mountPoint, manifest);
    this.otherScans.set(manifest.cardId, scan);
    return this.otherView(scan, manifest);
  }

  setOtherRemoval(
    card: CardView,
    id: string,
    on: boolean,
    guard?: () => Promise<void>,
  ): Promise<OtherStuffView[]> {
    return this.edit(card, async () => {
      await guard?.();
      return this.changeOtherRemoval(card, id, on);
    });
  }

  private async changeOtherRemoval(
    card: CardView,
    id: string,
    on: boolean,
  ): Promise<OtherStuffView[]> {
    const manifest = await this.manifest(card);
    const scan = this.otherScans.get(manifest.cardId);
    const item = scan?.items.find((i) => i.id === id);
    if (!scan || !item) throw new NotInScanError();
    const current = (manifest.removeOther ?? []).filter((p) => p !== item.path);
    const removeOther = on ? [...current, item.path] : current;
    const saved = await this.deps.cards.save(card.mountPoint, {
      ...manifest,
      removeOther: removeOther.length ? removeOther : undefined,
    });
    return this.otherView(scan, saved);
  }

  /** Take off the "other stuff" the kid picked; only files the latest scan saw, unchanged. */
  private async removeOther(
    card: CardView,
    manifest: CardManifest,
    onRemoved: () => void,
  ): Promise<CardManifest> {
    const paths = manifest.removeOther ?? [];
    if (!paths.length) return manifest;
    // After a restart there is no scan in memory: the kid's pick still names the folder.
    const scan =
      this.otherScans.get(manifest.cardId) ?? (await scanOtherStuff(card.mountPoint, manifest));
    const ids = scan.items.filter((i) => paths.includes(i.path)).map((i) => i.id);
    const log = (m: string) => this.deps.log('info', m);
    await removeOtherStuff(card.mountPoint, scan, ids, log, onRemoved);
    this.otherScans.delete(manifest.cardId);
    return this.deps.cards.save(card.mountPoint, { ...manifest, removeOther: undefined });
  }

  /** The list of the card being loaded, which must still be that card. */
  private async ownList(card: CardView): Promise<CardManifest> {
    const manifest = await this.manifest(card);
    if (card.cardId && manifest.cardId !== card.cardId) throw new CardSwappedError();
    return manifest;
  }

  /**
   * Whether an error that ended a go was the card's doing, and if so whether the card has gone;
   * null if it was something else. A card pulled out early shows up as almost any error, so
   * where the error doesn't say, the card being gone does.
   */
  private async cardTrouble(
    err: unknown,
    card: CardView,
    signal: AbortSignal,
  ): Promise<{ lost: CardLostError; gone: boolean } | null> {
    const known = cardError(err, card.mountPoint);
    const lost = known instanceof CardLostError ? known : null;
    // Stopping throws too, and then there is nothing to look into.
    if (!lost && (signal.aborted || notTheCard(err))) return null;
    // Another card in its place is certainly gone.
    const gone =
      lost?.cause instanceof CardSwappedError ||
      (await unlessAborted(
        this.deps.cardGone?.(card.volumeId, card.mountPoint) ?? Promise.resolve(!!lost),
        signal,
      ).catch(() => !!lost));
    if (lost) return { lost, gone };
    return gone ? { lost: new CardLostError(err), gone } : null;
  }

  /** Start loading the card in the background; events go through `push`. */
  start(
    card: CardView,
    source: ContentSource,
    books?: ContentSource,
    guard?: () => Promise<void>,
  ): void {
    if (this.running) throw new SyncBusyError();
    const abort = new AbortController();
    this.running = { volumeId: card.volumeId, abort };
    // Loading the card we were waiting for carries on the same load.
    const resumed = !!card.cardId && this.lost?.cardId === card.cardId;
    if (!resumed) this.emptyResumes = 0;
    this.lost = null;
    const nothing: SyncProgressView = { phase: 'preparing', filesDone: 0, filesTotal: 0 };
    const prior = resumed ? this.reached : null;
    this.reached = null;
    this.progress = {
      ...(prior?.progress ?? nothing),
      phase: 'preparing',
      current: undefined,
      fetchedBytes: undefined,
    };
    const { log } = this.deps;
    const unchecked = this.unchecked.get(card.cardId ?? '') ?? new Map<string, string>();
    if (card.cardId) this.unchecked.set(card.cardId, unchecked);
    // Telling someone how it goes must never be what stops a load.
    const push = (event: SyncEvent) => {
      try {
        this.deps.push(event);
      } catch (err) {
        log('warn', `could not report the sync: ${String(err)}`);
      }
    };
    const player = this.deps.player();
    // Main-process lag during the sync, logged so a Pi run shows whether the engine needs its
    // own process (PLAN Phase 3: measured ~1–6 ms of CPU per track on an M-series Mac).
    const lag = monitorEventLoopDelay({ resolution: 20 });
    lag.enable();
    this.done = (async () => {
      let outcome: SyncOutcome;
      let letSleep: (() => void) | undefined;
      // Kept out here: a load that ends in an error still says what it took off.
      let otherRemoved = 0;
      let takenOff = 0;
      // A load may go round again, so these add up.
      let added = 0;
      let retries = 0;
      // Set when the card errored: whether it has gone.
      let gone = false;
      /** All of it, with what was done before the card came out. */
      const totals = () => ({
        added: (prior?.added ?? 0) + added,
        removed: (prior?.removed ?? 0) + takenOff + otherRemoved,
      });
      try {
        letSleep = this.deps.keepAwake?.();
        await this.edits;
        let result: SyncResult;
        for (;;) {
          const before = takenOff;
          let addedNow = 0;
          // What was shown when this go began: it counts on from there.
          const from = this.progress!;
          try {
            await guard?.();
            const list = await this.ownList(card);
            const manifest = await this.removeOther(card, list, () => otherRemoved++);
            result = await runSync(manifest, {
              source,
              books,
              cards: this.deps.cards,
              mount: card.mountPoint,
              stagingRoot: this.deps.stagingRoot,
              preset: preset(manifest.layout.preset),
              bitrate: player.bitrate,
              signal: abort.signal,
              guard,
              log: (level, message) => log(level, `sync: ${message}`),
              findCover: this.deps.findCover,
              forget: this.deps.forget && (() => this.deps.forget!(card.volumeId)),
              unchecked,
              onRemoved: (n) => (takenOff = before + n),
              onAdded: (n) => (addedNow = n),
              copyDelayMs: this.deps.copyDelayMs,
              onProgress: (p) => {
                this.progress = onward(from, this.progress!, {
                  phase: p.phase,
                  filesDone: p.filesDone,
                  filesTotal: p.filesTotal,
                  current: p.current,
                  what: p.what,
                  fraction: p.fraction,
                  fetchedBytes: p.fetchedBytes,
                });
                push({ type: 'progress', progress: this.progress });
              },
            });
            break;
          } catch (err) {
            const trouble = await this.cardTrouble(err, card, abort.signal);
            if (!trouble) throw err;
            const { lost } = trouble;
            gone = trouble.gone;
            added += addedNow;
            if (addedNow) this.emptyResumes = 0;
            // Still there: it may only have been nudged. Carry on, and once more for as long as
            // that gets songs across.
            const again = !retries || addedNow > 0;
            if (gone || abort.signal.aborted || !again || retries === STAYED_RETRIES) throw lost;
            retries++;
            log('warn', `${lost.message}; the card is still there, carrying on`);
          }
        }
        if (result.status !== 'too-big') added += result.added;
        outcome =
          result.status === 'too-big'
            ? {
                status: 'too-big',
                shortByBytes: result.shortBy,
                removed: totals().removed,
              }
            : result.status === 'server-lost'
              ? {
                  status: result.status,
                  ...totals(),
                  failed: [],
                  error: this.deps.toError(result.error),
                  what: this.progress?.what,
                }
              : {
                  status: result.status,
                  ...totals(),
                  failed: result.failed.map(({ title, album, code }) => ({ title, album, code })),
                  notChecked: result.notChecked || undefined,
                  what: this.progress?.what,
                };
        if (result.status === 'server-lost')
          log('warn', `sync: server lost: ${result.error.code} ${result.error.message}`);
        if (result.status !== 'too-big' && result.failed.length) {
          log(
            'warn',
            `sync: ${result.failed.length} failed: ${result.failed.map((f) => `${f.title} (${f.reason})`).join('; ')}`,
          );
        }
      } catch (err) {
        if (abort.signal.aborted) {
          log('warn', `sync: stopped, after: ${String(err)}`);
          outcome = { status: 'cancelled', ...totals(), failed: [], what: this.progress?.what };
        } else if (err instanceof CardLostError) {
          log('warn', err.message);
          if (!added && resumed) this.emptyResumes++;
          if (gone && this.emptyResumes < EMPTY_RESUMES) {
            outcome = { status: 'card-lost' };
            if (card.cardId) this.lost = { cardId: card.cardId, name: card.owner?.name ?? '' };
            this.reached = { progress: this.progress!, ...totals() };
          } else {
            this.emptyResumes = 0;
            outcome = { status: 'card-failing' };
          }
        } else {
          log(
            'error',
            `sync failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
          );
          outcome = {
            status: 'error',
            error: this.deps.toError(err),
            removed: totals().removed,
          };
        }
      } finally {
        letSleep?.();
        this.running = null;
        this.progress = null;
      }
      lag.disable();
      log(
        'info',
        `sync finished: ${outcome.status} (main lag p99 ${Math.round(lag.percentile(99) / 1e6)} ms, max ${Math.round(lag.max / 1e6)} ms)`,
      );
      // A pulled card has a screen of its own for as long as it is out, and whoever pressed Stop knows.
      const told = ['card-lost', 'cancelled'].includes(outcome.status);
      this.last = {
        at: new Date().toISOString(),
        outcome,
        missedOn: (!told && card.cardId) || undefined,
      };
      for (const l of this.finishedListeners) {
        try {
          l(outcome, card);
        } catch (err) {
          log('warn', `could not report the end of the sync: ${String(err)}`);
        }
      }
      push({ type: 'finished', outcome });
      if (this.lost) for (const l of this.lostListeners) l();
    })();
  }

  cancel(): void {
    this.lost = null;
    this.running?.abort.abort();
  }
}
