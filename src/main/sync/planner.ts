import type { Track } from '@shared/library';
import type { ManifestFile } from '@shared/schemas/manifest';
import { availableBytes, estimateTrackBytes } from './estimate';
import { planAlbumPaths, pathState, albumKey } from './paths';
import type { PlayerPreset } from './presets';
import { decideOutput, type OutputDecision } from './transcode';

/**
 * The sync planner (PLAN §5.4): a pure function from desired state + manifest + card scan to
 * the operations that make the card match. Re-running after a completed sync yields no adds
 * and no deletes.
 */

export interface DesiredSelection {
  /** `selectionKey(...)` */
  key: string;
  /** Tracks in play order. */
  tracks: Track[];
}

export interface PlannedAdd {
  track: Track;
  path: string;
  output: OutputDecision;
  ownedBy: string[];
  estimatedBytes: number;
  /** True when replacing our own file that went missing, changed size or held something else. */
  readd: boolean;
}

export interface SyncPlan {
  /** Our files no longer wanted; size matched, safe to delete. */
  deletes: ManifestFile[];
  /** Manifest entries to drop without touching the card (already gone, or changed by someone). */
  forgets: ManifestFile[];
  /** Files that stay, with ownedBy updated. */
  keeps: ManifestFile[];
  /** In write order: album by album, in selection order. */
  adds: PlannedAdd[];
  bytesToAdd: number;
  bytesFreed: number;
}

export interface PlanInput {
  desired: DesiredSelection[];
  manifestFiles: ManifestFile[];
  /** Every file on the card: card-relative path → size. */
  card: Map<string, number>;
  preset: PlayerPreset;
  asciiOnly: boolean;
  musicRoot: string;
  booksRoot?: string;
  bitrate: number;
  /** The source's conversion cap (`ContentSource.maxTranscodeBitrate`). */
  maxTranscode?: number;
  cluster: number;
  /**
   * Selection keys whose tracks we can't list right now (item unavailable to the kid, or a
   * fetch failed). Their files are kept untouched instead of being deleted.
   */
  pinned?: Set<string>;
  /** Selection key → songs it holds on to without listing them: kept, never fetched. */
  held?: Map<string, Set<string>>;
}

/**
 * Albums whose files without a stamp, from an older version, can't be trusted: parts have come or
 * gone since, so the same ID may stand for another. Once some have a stamp, a load has begun to
 * put that right, and the others are still to do.
 */
function movedAlbums(tracks: Track[], files: ManifestFile[]): Set<string> {
  const known = new Map(files.map((f) => [f.itemId, f]));
  const now = new Set(tracks.map((t) => t.id));
  const moved = new Set<string>();
  for (const t of tracks) {
    const f = known.get(t.id);
    if (t.stamp && (!f || f.origin.etag)) moved.add(t.albumId);
  }
  for (const f of files) if (f.albumId && !now.has(f.itemId)) moved.add(f.albumId);
  return moved;
}

export function plan(input: PlanInput): SyncPlan {
  const { preset: p } = input;

  // Desired tracks, deduped, with the union of selections that want them; first-seen order.
  const wanted = new Map<string, { track: Track; ownedBy: string[] }>();
  for (const sel of input.desired) {
    for (const track of sel.tracks) {
      const w = wanted.get(track.id);
      if (w) {
        if (!w.ownedBy.includes(sel.key)) w.ownedBy.push(sel.key);
      } else wanted.set(track.id, { track, ownedBy: [sel.key] });
    }
  }

  const deletes: ManifestFile[] = [];
  const forgets: ManifestFile[] = [];
  const keeps: ManifestFile[] = [];
  const readd = new Map<string, ManifestFile>();
  const kept = new Set<string>();
  /** Room taken by our files that something else is written over. */
  let overwritten = 0;

  const moved = movedAlbums(
    [...wanted.values()].map((w) => w.track),
    input.manifestFiles,
  );
  const pinned = input.pinned ?? new Set<string>();
  for (const f of input.manifestFiles) {
    const onCard = input.card.get(f.path);
    const w = wanted.get(f.itemId);
    const pins = f.ownedBy.filter((k) => pinned.has(k) || input.held?.get(k)?.has(f.itemId));
    if (!w && pins.length) {
      if (onCard === undefined) forgets.push(f);
      else keeps.push({ ...f, ownedBy: pins });
      continue;
    }
    if (!w) {
      if (onCard === f.size) deletes.push(f);
      else forgets.push(f);
      continue;
    }
    const stamp = w.track.stamp;
    const other = !!stamp && (f.origin.etag ? f.origin.etag !== stamp : moved.has(w.track.albumId));
    if (other && onCard === f.size) overwritten += f.size;
    if (onCard === f.size && !other && !kept.has(f.itemId)) {
      keeps.push({ ...f, ownedBy: [...new Set([...w.ownedBy, ...pins])] });
      kept.add(f.itemId);
    } else if (!kept.has(f.itemId) && !readd.has(f.itemId)) {
      readd.set(f.itemId, f);
    } else {
      forgets.push(f); // duplicate manifest entry for the same item
    }
  }

  // Paths: kept and re-added files keep their path; new tracks get fresh ones, album by album.
  const state = pathState(
    input.musicRoot,
    input.manifestFiles.filter((f) => kept.has(f.itemId) || readd.has(f.itemId)),
    [...input.card.keys()],
    input.booksRoot,
  );
  const albums = new Map<string, Track[]>();
  for (const { track } of wanted.values()) {
    if (kept.has(track.id)) continue;
    const key = albumKey(track);
    const list = albums.get(key) ?? [];
    list.push(track);
    albums.set(key, list);
  }

  const adds: PlannedAdd[] = [];
  for (const tracks of albums.values()) {
    const outputs = new Map(
      tracks.map((t) => [t.id, decideOutput(t, p, input.bitrate, input.maxTranscode)]),
    );
    const paths = planAlbumPaths(tracks, (t) => outputs.get(t.id)!.ext, p, input.asciiOnly, state);
    for (const t of tracks) {
      const output = outputs.get(t.id)!;
      adds.push({
        track: t,
        path: paths.get(t.id)!,
        output,
        ownedBy: [...wanted.get(t.id)!.ownedBy],
        estimatedBytes: estimateTrackBytes(t, output, {
          cluster: input.cluster,
          withArt: p.artPx > 0,
        }),
        readd: readd.has(t.id),
      });
    }
  }

  return {
    deletes,
    forgets,
    keeps,
    adds,
    bytesToAdd: adds.reduce((n, a) => n + a.estimatedBytes, 0),
    bytesFreed: deletes.reduce((n, f) => n + f.size, overwritten),
  };
}

/** Does the plan fit? (PLAN §5.8: refuse to start if not.) */
export function fits(
  planned: SyncPlan,
  card: { freeBytes: number; sizeBytes: number },
): { fits: boolean; shortBy: number } {
  const avail = availableBytes({
    freeBytes: card.freeBytes,
    cardBytes: card.sizeBytes,
    freedByDeletes: planned.bytesFreed,
  });
  const shortBy = Math.max(0, planned.bytesToAdd - avail);
  return { fits: shortBy === 0, shortBy };
}
