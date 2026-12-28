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

type Sized = { type: ManifestSelection['type']; id: string; albumId?: string; bytes: number };

/** Leaves out single songs whose whole album is there too: the album counts them already. */
function withoutDoubles(picks: Sized[]): Sized[] {
  const albums = new Set(picks.filter((p) => p.type === 'MusicAlbum').map((p) => p.id));
  return picks.filter((p) => p.type !== 'Audio' || !p.albumId || !albums.has(p.albumId));
}

const sized = (s: ManifestSelection): Sized => ({ ...s, bytes: s.estimatedBytes ?? 0 });

/** What the next sync will add and free, from the manifest alone. */
export function pendingBytes(
  manifest: CardManifest,
  inUse: (s: ManifestSelection) => boolean = () => true,
): { adding: number; freeing: number } {
  const owned = new Set(manifest.files.flatMap((f) => f.ownedBy));
  const waiting: Sized[] = [];
  const removing = new Set<string>();
  for (const s of manifest.selections) {
    const key = selectionKey(s);
    const state = pickState(s, owned.has(key) ? 1 : 0);
    if (state === 'remove') removing.add(key);
    else if (state && inUse(s)) waiting.push(sized(s));
  }
  const adding = withoutDoubles(waiting).reduce((n, p) => n + p.bytes, 0);
  let freeing = 0;
  for (const f of manifest.files) if (f.ownedBy.every((k) => removing.has(k))) freeing += f.size;
  return { adding, freeing };
}

/**
 * The least that loading a new pick on top of the waiting ones can take. The list doesn't say
 * which songs a waiting pick wants: albums never share any, nor do single songs from other
 * albums, but a playlist may share all of them.
 * Refusing a pick wrongly is worse than letting one through, as a load checks the room again.
 */
export function neededBytes(
  manifest: CardManifest,
  add: Sized,
  inUse: (s: ManifestSelection) => boolean = () => true,
): number {
  const owned = new Set(manifest.files.flatMap((f) => f.ownedBy));
  const waiting: Sized[] = [add];
  for (const s of manifest.selections) {
    const state = pickState(s, owned.has(selectionKey(s)) ? 1 : 0);
    if (state && state !== 'remove' && inUse(s)) waiting.push(sized(s));
  }
  let apart = 0;
  let largest = 0;
  for (const p of withoutDoubles(waiting)) {
    // A song that can't be placed may be on any of the albums.
    if (p.type === 'MusicAlbum' || (p.type === 'Audio' && p.albumId)) apart += p.bytes;
    else largest = Math.max(largest, p.bytes);
  }
  return Math.max(apart, largest);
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

/** Room for more picks, once everything waiting is loaded. */
export function roomLeft(
  pending: { adding: number; freeing: number },
  card: { freeBytes: number; sizeBytes: number },
): number {
  const avail = availableBytes({
    freeBytes: card.freeBytes,
    cardBytes: card.sizeBytes,
    freedByDeletes: pending.freeing,
  });
  return Math.max(0, avail - pending.adding);
}
