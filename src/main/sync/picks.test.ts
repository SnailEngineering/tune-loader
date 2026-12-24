import { describe, expect, it } from 'vitest';
import type { ManifestSelection } from '@shared/schemas/manifest';
import { contentOf, pickState } from './picks';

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
