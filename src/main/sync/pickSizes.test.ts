import { describe, expect, it } from 'vitest';
import { selectionKey, type CardManifest, type ManifestSelection } from '@shared/schemas/manifest';
import { pendingBytes } from './budget';
import { pickSizes } from './pickSizes';

const FROM = { source: 'jellyfin' as const, serverId: 's' };
type Type = ManifestSelection['type'];
const keyOf = (type: Type, id: string) => selectionKey({ ...FROM, type, id });

/** On the card and up to date, unless told otherwise. */
const pick = (type: Type, id: string, over: Partial<ManifestSelection> = {}) =>
  ({
    ...FROM,
    type,
    id,
    name: id,
    addedAt: '2026-12-10T00:00:00.000Z',
    content: { hash: 'h', songs: 2 },
    loaded: 'h',
    ...over,
  }) as ManifestSelection;
const waiting = (estimatedBytes?: number) => ({ loaded: undefined, estimatedBytes });
const file = (size: number, ...owners: [Type, string][]) =>
  ({ size, ownedBy: owners.map(([t, id]) => keyOf(t, id)) }) as CardManifest['files'][number];
const card = (selections: ManifestSelection[], files: CardManifest['files'] = []) =>
  ({ selections, files }) as unknown as CardManifest;

const A: [Type, string] = ['MusicAlbum', 'a'];
const B: [Type, string] = ['MusicAlbum', 'b'];
const P: [Type, string] = ['Playlist', 'p'];
const S: [Type, string] = ['Audio', 's'];

describe('pickSizes', () => {
  it('counts a song two picks share for neither, until one of them comes off', () => {
    const files = [file(100, A), file(10, A, P), file(5, P)];
    const m = card([pick(...A), pick(...P)], files);
    const sizes = pickSizes(m);
    expect(sizes.get(keyOf(...A))).toEqual({ bytes: 100, is: 'exact', shared: 'some' });
    expect(sizes.get(keyOf(...P))).toEqual({ bytes: 5, is: 'exact', shared: 'some' });

    const off = pickSizes(card([pick(...A, { remove: true }), pick(...P)], files));
    expect(off.get(keyOf(...A))).toEqual({ bytes: 100, is: 'exact', shared: 'some' });
    expect(off.get(keyOf(...P))).toEqual({ bytes: 15, is: 'exact', shared: 'none' });
  });

  it('says when taking a pick off frees nothing', () => {
    const sizes = pickSizes(card([pick(...A), pick(...P)], [file(100, A), file(10, A, P)]));
    expect(sizes.get(keyOf(...P))).toEqual({ bytes: 0, is: 'exact', shared: 'all' });
  });

  it('estimates what is waiting, and adds what is there of a half-loaded pick', () => {
    const m = card([pick(...A, waiting(300)), pick(...B, waiting(50))], [file(20, B)]);
    const sizes = pickSizes(m);
    expect(sizes.get(keyOf(...A))).toEqual({ bytes: 300, is: 'about', shared: 'none' });
    expect(sizes.get(keyOf(...B))).toEqual({ bytes: 70, is: 'about', shared: 'none' });
  });

  it('promises no more than "up to" while a waiting pick may want the same songs', () => {
    const is = (...picks: ManifestSelection[]) =>
      [...pickSizes(card(picks, [file(100, A), file(10, S)])).values()].map((s) => s.is);
    expect(is(pick(...A), pick(...P, waiting(300)))).toEqual(['up-to', 'about']);
    expect(is(pick(...A, waiting(5)), pick(...P, waiting(300)))).toEqual(['up-to', 'up-to']);
    // Albums never share songs, nor does a song from another album.
    expect(is(pick(...A), pick(...B, waiting(300)))).toEqual(['exact', 'about']);
    expect(is(pick(...S, { albumId: 'x' }), pick(...B, waiting(300)))).toEqual(['exact', 'about']);
    expect(is(pick(...S, { albumId: 'b' }), pick(...B, waiting(300)))).toEqual(['up-to', 'about']);
    // Nor do picks from other music.
    expect(is(pick(...A), pick(...P, { ...waiting(300), serverId: 'other' }))).toEqual([
      'exact',
      'about',
    ]);
  });

  it('gives a song that waits with its album no size of its own', () => {
    const m = card([pick(...A, waiting(300)), pick(...S, { ...waiting(30), albumId: 'a' })]);
    expect(pickSizes(m).get(keyOf(...S))).toEqual({ bytes: 0, is: 'exact', shared: 'all' });
  });

  it('leaves out what it cannot know, and an empty playlist', () => {
    const empty = { content: { hash: 'h', songs: 0 } };
    expect(pickSizes(card([pick(...A, waiting())])).size).toBe(0);
    expect(pickSizes(card([pick(...P, { ...empty, ...waiting(0) })])).size).toBe(0);
    expect(pickSizes(card([pick(...P, empty)])).size).toBe(0);
  });

  it('is what the room left grows by, or less where it says so', () => {
    const picks = [
      pick(...A),
      pick(...B, waiting(50)),
      pick(...P),
      pick(...S, { ...waiting(30), albumId: 'b' }),
    ];
    const files = [file(100, A), file(10, A, P), file(5, P), file(20, B)];
    const room = (selections: ManifestSelection[], left = files) => {
      const { adding, freeing } = pendingBytes(card(selections, left));
      return freeing - adding;
    };
    for (const s of picks) {
      const key = selectionKey(s);
      const has = files.some((f) => f.ownedBy.includes(key));
      const off = has
        ? picks.map((x) => (x === s ? { ...x, remove: true } : x))
        : picks.filter((x) => x !== s);
      const { bytes, is } = pickSizes(card(picks, files)).get(key)!;
      const freed = room(off) - room(picks);
      if (is === 'up-to') expect(freed).toBeLessThanOrEqual(bytes);
      else expect(freed).toBe(bytes);
    }
  });
});
