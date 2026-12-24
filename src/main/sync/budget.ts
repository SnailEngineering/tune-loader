import type { Track } from '@shared/library';
import { selectionKey, type CardManifest, type ManifestSelection } from '@shared/schemas/manifest';
import { availableBytes, estimateTrackBytes } from './estimate';
import type { PlayerPreset } from './presets';
import { pickState } from './picks';
import { decideOutput } from './transcode';

/**
 * Pick-time space check (PLAN §4.2 space meter): a kid can't pick more than fits. Uses the
 * estimate stored on each selection when it was picked; the engine re-checks with a full plan.
 */

/** Bytes a new selection will add: its tracks that aren't on the card yet. */
export function selectionBytes(
  tracks: Track[],
  manifest: CardManifest,
  opts: { preset: PlayerPreset; bitrate: number; maxTranscode?: number; cluster: number },
): number {
  const onCard = new Set(manifest.files.map((f) => f.itemId));
  const seen = new Set<string>();
  let total = 0;
  for (const t of tracks) {
    if (onCard.has(t.id) || seen.has(t.id)) continue;
    seen.add(t.id);
    total += estimateTrackBytes(t, decideOutput(t, opts.preset, opts.bitrate, opts.maxTranscode), {
      cluster: opts.cluster,
      withArt: opts.preset.artPx > 0,
    });
  }
  return total;
}

/** What the next sync will add and free, from the manifest alone. */
export function pendingBytes(
  manifest: CardManifest,
  inUse: (s: ManifestSelection) => boolean = () => true,
): { adding: number; freeing: number } {
  const owned = new Set(manifest.files.flatMap((f) => f.ownedBy));
  let adding = 0;
  const removing = new Set<string>();
  for (const s of manifest.selections) {
    const key = selectionKey(s);
    const state = pickState(s, owned.has(key) ? 1 : 0);
    if (state === 'remove') removing.add(key);
    else if (state && inUse(s)) adding += s.estimatedBytes ?? 0;
  }
  let freeing = 0;
  for (const f of manifest.files) if (f.ownedBy.every((k) => removing.has(k))) freeing += f.size;
  return { adding, freeing };
}

/** How far over the card a pending set of changes would be (0 = fits). */
export function overBy(
  pending: { adding: number; freeing: number },
  card: { freeBytes: number; sizeBytes: number },
): number {
  const avail = availableBytes({
    freeBytes: card.freeBytes,
    cardBytes: card.sizeBytes,
    freedByDeletes: pending.freeing,
  });
  return Math.max(0, pending.adding - avail);
}
