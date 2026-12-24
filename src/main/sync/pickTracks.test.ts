import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { claimedCard, fakePick, fakeSource, fakeTrack } from '../../../test/unit-helpers';
import { NetError } from '../net/errors';
import type { ContentSource } from '../sources/contentSource';
import { runSync } from './engine';
import { pickTracks } from './pickTracks';

const tracks = [1, 2, 3].map((n) => fakeTrack('a', n));
const song = (n: number, albumId?: string) => ({
  ...fakePick('Audio', `a-${n}`),
  name: `Song ${n}`,
  albumId,
});
const make = (found = tracks) => {
  const source = fakeSource({ a: tracks });
  const search = vi.fn(async () => ({ artists: [], albums: [], tracks: found }));
  const albumTracks = vi.fn(source.albumTracks);
  return Object.assign(source, { search, albumTracks });
};

describe('pickTracks', () => {
  it('finds a song on its album, without searching', async () => {
    const source = make();
    expect(await pickTracks(source, song(2, 'a'))).toEqual([tracks[1]]);
    expect(source.search).not.toHaveBeenCalled();
  });

  it('searches for one whose album is not known, or has gone', async () => {
    const source = make();
    expect(await pickTracks(source, song(2))).toEqual([tracks[1]]);
    source.albumTracks.mockRejectedValue(new NetError('not-found', 'gone'));
    expect(await pickTracks(source, song(3, 'old'))).toEqual([tracks[2]]);
  });

  it('says so when it has gone, but not when the server could not be asked', async () => {
    await expect(pickTracks(make([]), song(9, 'a'))).rejects.toMatchObject({ code: 'not-found' });
    const down = make();
    down.albumTracks.mockRejectedValue(new NetError('unreachable', 'down'));
    await expect(pickTracks(down, song(1, 'a'))).rejects.toMatchObject({ code: 'unreachable' });
    expect(down.search).not.toHaveBeenCalled();
  });
});

describe('loading single songs', () => {
  const onCard = (mount: string) =>
    (readdirSync(join(mount, 'Music'), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.mp3'))
      .map((f) => /Song \d/.exec(f)![0])
      .sort();

  it('loads just those, asks for their album once, and keeps them when the album goes', async () => {
    const source = make();
    const card = await claimedCard(source as ContentSource);
    const first = await runSync(card.picking(song(1, 'a'), song(3, 'a')), card.deps);
    expect(first).toMatchObject({ status: 'done', added: 2 });
    expect(onCard(card.mount)).toEqual(['Song 1', 'Song 3']);
    expect(source.albumTracks).toHaveBeenCalledTimes(1);

    const album = fakePick('MusicAlbum', 'a');
    const second = await runSync(
      { ...first.manifest, selections: [...first.manifest.selections, album] },
      card.deps,
    );
    expect(second).toMatchObject({ status: 'done', added: 1, removed: 0 });
    const selections = second.manifest.selections.map((s) =>
      s.type === 'MusicAlbum' ? { ...s, remove: true } : s,
    );
    const third = await runSync({ ...second.manifest, selections }, card.deps);
    expect(third).toMatchObject({ status: 'done', added: 0, removed: 1 });
    expect(onCard(card.mount)).toEqual(['Song 1', 'Song 3']);
  });

  it('still finds a song after an older version dropped its album from the list', async () => {
    const source = make([]);
    const card = await claimedCard(source as ContentSource);
    const { manifest } = await runSync(card.picking(song(2, 'a')), card.deps);
    const again = await runSync(
      { ...manifest, selections: [song(2)], inProgress: null },
      card.deps,
    );
    expect(again).toMatchObject({ status: 'done', added: 0, removed: 0 });
    expect(again.manifest.selections[0]!.unavailableSince).toBeUndefined();
  });

  it('keeps a song that its source no longer has', async () => {
    const source = make([]);
    const card = await claimedCard(source as ContentSource);
    const { manifest } = await runSync(card.picking(song(2, 'a')), card.deps);
    source.albumTracks.mockResolvedValue([]);
    const again = await runSync(manifest, card.deps);
    expect(again).toMatchObject({ status: 'done', removed: 0 });
    expect(onCard(card.mount)).toEqual(['Song 2']);
    expect(again.manifest.selections[0]!.unavailableSince).toBeDefined();
  });
});
