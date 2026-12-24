import type { Track } from '@shared/library';
import type { OutputDecision } from './transcode';

/** Free-space estimation (PLAN §5.8). Pure; the engine re-checks with real sizes during sync. */

export const TAG_OVERHEAD = 4 * 1024;
export const ART_OVERHEAD = 120 * 1024;

const roundUp = (n: number, cluster: number) => Math.ceil(n / cluster) * cluster;

/** Bytes one track will take on the card (rounded to the cluster size). */
export function estimateTrackBytes(
  track: Track,
  out: OutputDecision,
  opts: { cluster: number; withArt: boolean },
): number {
  const overhead = TAG_OVERHEAD + (opts.withArt ? ART_OVERHEAD : 0);
  const audio =
    // Unknown length: the original's size is the best (and usually a too-high) guess.
    track.file.sizeBytes && (!out.transcode || !track.durationMs)
      ? track.file.sizeBytes
      : Math.ceil((track.durationMs / 1000) * ((out.bitrate ?? 320_000) / 8) * 1.01);
  return roundUp(audio + overhead, Math.max(opts.cluster, 512));
}

/** Space we may fill: free + what the plan deletes − margin (max of 2% of the card, 64 MB). */
export function availableBytes(opts: {
  freeBytes: number;
  cardBytes: number;
  freedByDeletes: number;
}): number {
  const margin = Math.max(opts.cardBytes * 0.02, 64 * 1024 * 1024);
  return Math.max(0, opts.freeBytes + opts.freedByDeletes - margin);
}
