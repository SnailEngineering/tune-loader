import { describe, expect, it } from 'vitest';
import type { ManifestSelection } from '@shared/schemas/manifest';
import { checkedPick, contentOf, pickState } from './picks';

const pick: ManifestSelection = {
  source: 'jellyfin',
  serverId: 's',
  type: 'MusicAlbum',
  id: 'a',
  name: 'A',
  addedAt: '2026-12-09T00:00:00.000Z',
};
const content = contentOf(['1', '2']);

describe('contentOf', () => {
  it('tells order and songs apart, not repeats', () => {
    expect(contentOf(['1', '2', '1'])).toEqual(content);
    expect(content.songs).toBe(2);
    expect(content.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(contentOf(['2', '1']).hash).not.toBe(content.hash);
    expect(contentOf(['1', '2', '3']).hash).not.toBe(content.hash);
  });
});

describe('pickState', () => {
  it.each([
    ['taken off', { remove: true, content, loaded: content.hash }, 2, 'remove'],
    ['gone from the source', { unavailableSince: pick.addedAt }, 0, null],
    ['new, from an older version', {}, 0, 'add'],
    ['with songs, from an older version', {}, 1, null],
    ['loaded', { content, loaded: content.hash }, 2, null],
    [
      'loaded, with no songs to have',
      { content: contentOf([]), loaded: contentOf([]).hash },
      0,
      null,
    ],
    ['changed since', { content, loaded: 'before' }, 2, 'update'],
    ['not loaded yet', { content }, 0, 'add'],
    ['partly loaded', { content }, 1, 'finish'],
  ] as const)('%s', (_label, over, files, state) => {
    expect(pickState({ ...pick, ...over }, files)).toBe(state);
  });
});

describe('checkedPick', () => {
  const check = (s: ManifestSelection, ids: string[], owned: string[]) => {
    const next = checkedPick(s, ids, new Set(owned));
    return [pickState(next, owned.length), next.loaded === next.content!.hash];
  };

  it('works out what an older version left on the card', () => {
    expect(check(pick, ['1', '2'], ['2', '1'])).toEqual([null, true]);
    expect(check(pick, ['1', '2'], ['1', '2', '3'])).toEqual(['update', false]);
    expect(check(pick, ['1', '2'], ['1'])).toEqual(['finish', false]);
    expect(check(pick, [], ['1'])).toEqual(['update', false]);
    expect(check(pick, ['1'], [])).toEqual(['add', false]);
  });

  it('sees a change to a loaded pick, and a change back', () => {
    const loaded = { ...pick, content, loaded: content.hash };
    expect(checkedPick(loaded, ['1', '2'], new Set(['1', '2']))).toBe(loaded);
    const changed = checkedPick({ ...loaded, failedSongs: 1 }, ['1'], new Set(['1', '2']));
    expect([pickState(changed, 2), changed.failedSongs]).toEqual(['update', undefined]);
    expect(pickState(checkedPick(changed, ['1', '2'], new Set(['1', '2'])), 2)).toBeNull();
  });
});

describe('checkedPick, for a pick never completely loaded', () => {
  const unfinished = { ...pick, content: contentOf(['1', '2', '3']), failedSongs: 1 };
  const check = (over: Partial<ManifestSelection>, owned: string[]) => {
    const next = checkedPick({ ...unfinished, ...over }, ['1', '2'], new Set(owned));
    return pickState(next, owned.length);
  };

  it('counts it as loaded once the song it lacked has gone from the source', () => {
    expect(check({}, ['1', '2'])).toBeNull();
    expect(check({}, ['1'])).toBe('finish');
  });

  it('still asks for a load when there is something to write or remove', () => {
    expect(check({ type: 'Playlist' }, ['1', '2'])).toBe('update');
    expect(check({}, ['1', '2', '3'])).toBe('update');
  });
});

describe('checkedPick, for a pick that only gains', () => {
  it('counts extra songs as fine, and missing ones as not', () => {
    const kept = { ...pick, keepSongs: true };
    const extra = checkedPick(kept, ['1', '2'], new Set(['1', '2', '3']));
    expect([pickState(extra, 3), extra.loaded]).toEqual([null, content.hash]);
    const short = checkedPick(kept, ['1', '2'], new Set(['1', '3']));
    expect(pickState(short, 2)).toBe('finish');
  });
});
