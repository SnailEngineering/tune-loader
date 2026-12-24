import { createHash } from 'node:crypto';
import type { ManifestSelection } from '@shared/schemas/manifest';

/**
 * How much of each pick is on the card. The manifest records what the source said a pick holds
 * (`content`) and which version of that is completely on the card (`loaded`). Older versions drop
 * both, so a missing one means "not known".
 */

export type PickState = 'add' | 'finish' | 'update' | 'remove' | null;

type Content = NonNullable<ManifestSelection['content']>;

const distinct = (ids: string[]) => [...new Set(ids)];

/** Stands for these songs in this order. */
export function contentOf(trackIds: string[]): Content {
  const ids = distinct(trackIds);
  const hash = createHash('sha1').update(JSON.stringify(ids)).digest('hex').slice(0, 16);
  return { hash, songs: ids.length };
}

/** What the next load has to do for a pick that has `filesOwned` files on the card. */
export function pickState(s: ManifestSelection, filesOwned: number): PickState {
  if (s.remove) return 'remove';
  if (s.unavailableSince) return null;
  if (!s.content) return filesOwned ? null : 'add';
  if (s.loaded === s.content.hash) return null;
  if (s.loaded) return 'update';
  return filesOwned ? 'finish' : 'add';
}

/** Songs a pick wants and hasn't got, and the room they need. */
function missing(trackIds: string[], have: Set<string>, bytes: Map<string, number>) {
  const ids = distinct(trackIds).filter((id) => !have.has(id));
  return { songs: ids.length, bytes: ids.reduce((n, id) => n + (bytes.get(id) ?? 0), 0) };
}

/** As a load starts: a pull or crash from here on leaves it unfinished by itself. */
export function startedPick(
  s: ManifestSelection,
  trackIds: string[],
  kept: Set<string>,
  bytes: Map<string, number>,
): ManifestSelection {
  const content = contentOf(trackIds);
  const todo = missing(trackIds, kept, bytes);
  const still = s.loaded === content.hash && !todo.songs;
  return {
    ...s,
    content,
    loaded: still ? s.loaded : undefined,
    failedSongs: undefined,
    estimatedBytes: still ? undefined : todo.bytes,
  };
}

/** As a load ends. `failed` is only counted for a load that ran to its end. */
export function finishedPick(
  s: ManifestSelection,
  trackIds: string[],
  have: Set<string>,
  bytes: Map<string, number>,
  end: { written: boolean; complete: boolean },
): ManifestSelection {
  const todo = missing(trackIds, have, bytes);
  const done = !todo.songs && end.written;
  return {
    ...s,
    loaded: done ? s.content?.hash : undefined,
    failedSongs: end.complete && todo.songs ? todo.songs : undefined,
    estimatedBytes: done ? undefined : todo.bytes,
  };
}

/**
 * The source says a pick holds these songs now; `owned` are the ones on the card for it. Returns
 * `s` itself if that is nothing new.
 */
export function checkedPick(
  s: ManifestSelection,
  trackIds: string[],
  owned: Set<string>,
): ManifestSelection {
  const content = contentOf(trackIds);
  if (s.content?.hash === content.hash) return s;
  let loaded = s.loaded;
  // A card an older version loaded: what it has says whether this pick is all there.
  if (!s.content && owned.size) {
    const all = distinct(trackIds).every((id) => owned.has(id));
    const extras = owned.size > content.songs;
    loaded = !all ? undefined : extras ? 'before' : content.hash;
  }
  return { ...s, content, loaded, failedSongs: undefined };
}
