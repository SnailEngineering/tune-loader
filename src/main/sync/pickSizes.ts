import type { PickSize } from '@shared/ipc';
import { selectionKey, type CardManifest, type ManifestSelection } from '@shared/schemas/manifest';
import { pickState } from './picks';

/**
 * How much room each pick takes, as a kid making room wants to know it: what taking that one off
 * frees. From the card's list alone, in one go through its files.
 */

const sameSource = (a: ManifestSelection, b: ManifestSelection) =>
  a.source === b.source && a.serverId === b.serverId;

/** Whether `a` and `b` may want the same songs. The list doesn't say what a waiting pick holds. */
function mayShare(a: ManifestSelection, b: ManifestSelection): boolean {
  if (!sameSource(a, b)) return false;
  if (a.type === 'Playlist' || b.type === 'Playlist') return true;
  if (a.type === b.type) return false;
  const [song, album] = a.type === 'Audio' ? [a, b] : [b, a];
  return !song.albumId || song.albumId === album.id;
}

/** By selection key. A pick of unknown size is left out. */
export function pickSizes(
  manifest: CardManifest,
  inUse: (s: ManifestSelection) => boolean = () => true,
): Map<string, PickSize> {
  const going = new Set(manifest.selections.filter((s) => s.remove).map(selectionKey));
  const files = new Map<string, { own: number; count: number; shared: number }>();
  for (const f of manifest.files) {
    const staying = f.ownedBy.filter((k) => !going.has(k));
    for (const key of f.ownedBy) {
      const sum = files.get(key) ?? { own: 0, count: 0, shared: 0 };
      sum.count++;
      if (staying.some((k) => k !== key)) sum.shared++;
      else sum.own += f.size;
      files.set(key, sum);
    }
  }
  /** What the next load puts on, or adds to. */
  const waiting = manifest.selections.filter((s) => {
    const state = pickState(s, files.get(selectionKey(s))?.count ?? 0);
    return state && state !== 'remove' && inUse(s);
  });
  const isWaiting = new Set(waiting);
  const albums = waiting.filter((s) => s.type === 'MusicAlbum');

  const sizes = new Map<string, PickSize>();
  for (const s of manifest.selections) {
    const key = selectionKey(s);
    const { own, count, shared } = files.get(key) ?? { own: 0, count: 0, shared: 0 };
    let coming = 0;
    if (isWaiting.has(s)) {
      if (s.estimatedBytes === undefined && !count) continue;
      // A song that comes with its album takes no room of its own.
      const withAlbum =
        s.type === 'Audio' && albums.some((a) => a.id === s.albumId && sameSource(a, s));
      coming = withAlbum ? 0 : (s.estimatedBytes ?? 0);
    } else if (!count) continue;
    const bytes = own + coming;
    if (!bytes && !shared && !s.content?.songs) continue; // an empty playlist
    const maybeLess = bytes > 0 && waiting.some((w) => w !== s && mayShare(w, s));
    sizes.set(key, {
      bytes,
      is: maybeLess ? 'up-to' : coming ? 'about' : 'exact',
      shared: !bytes ? 'all' : shared ? 'some' : 'none',
    });
  }
  return sizes;
}
