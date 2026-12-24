import { describe, expect, it } from 'vitest';
import type { CardProblem, CardView } from '@shared/ipc';
import {
  canTakeOut,
  choose,
  firstUnused,
  ignoredNote,
  kindOf,
  newlyInserted,
  ownerOf,
} from './cardChoice';

const card = (volumeId: string, ...problems: CardProblem[]) =>
  ({ volumeId, label: volumeId.toUpperCase(), problems }) as CardView;

const ready = card('ready');
const other = card('other');
const closed = card('closed', 'not-mounted');
const locked = card('locked', 'read-only');
const big = card('backup', 'too-big');
const music = card('library', 'holds-music');

describe('kindOf', () => {
  it.each<[CardProblem[], string]>([
    [[], 'ready'],
    [['not-mounted'], 'closed'],
    [['not-mounted', 'read-only'], 'fixable'],
    [['read-only'], 'fixable'],
    [['unsupported-fs'], 'fixable'],
    [['music-unknown'], 'fixable'],
    [['newer-list'], 'fixable'],
    [['damaged-list'], 'fixable'],
    [['unreadable'], 'fixable'],
    [['too-big'], 'ignore'],
    [['holds-music'], 'ignore'],
    [['not-mounted', 'too-big'], 'ignore'],
  ])('%j is %s', (problems, kind) => {
    expect(kindOf(card('a', ...problems))).toBe(kind);
  });
});

describe('choose', () => {
  it.each<[string, CardView[], string | null, string, string?]>([
    ['nothing in', [], null, 'insert'],
    ['one card', [ready], null, 'card', 'ready'],
    ['a card beside a backup drive', [big, ready], null, 'card', 'ready'],
    ['a card beside a closed one', [closed, ready], null, 'card', 'ready'],
    ['a card beside a locked one', [locked, ready], null, 'card', 'ready'],
    ['two cards', [ready, other], null, 'picker'],
    ['only drives that are never cards', [big, music], null, 'insert'],
    ['one closed card', [big, closed], null, 'card', 'closed'],
    ['one locked card', [locked], null, 'card', 'locked'],
    ['two that need something', [closed, locked], null, 'picker'],
    ['the one picked', [ready, other], 'other', 'card', 'other'],
    ['a picked card that has gone', [ready, locked], 'other', 'card', 'ready'],
  ])('%s', (_l, cards, picked, show, id) => {
    const got = choose(cards, picked);
    expect([got.show, got.card?.volumeId]).toEqual([show, id]);
  });

  it('names the drives it passed over', () => {
    expect(choose([big, ready, music], null).ignored).toEqual([big, music]);
    expect(ignoredNote(big)).toBe("BACKUP can't be a music card: this drive is too big.");
    expect(ignoredNote({ ...music, label: '' })).toBe(
      "A drive can't be a music card: your music library is on it.",
    );
  });
});

it('offers to take out every open card, but not the big drives', () => {
  const unsure = card('unsure', 'music-unknown');
  expect(canTakeOut([ready, other, closed, locked, big, music, unsure])).toEqual([
    ready,
    other,
    locked,
  ]);
});

describe('newlyInserted', () => {
  it.each<[string, string[], CardView[], string[]]>([
    ['a card put in', [], [ready], ['ready']],
    ['an ejected card left in the slot', ['ready'], [closed, ready], ['closed']],
    ['a card that was only mounted', ['closed'], [closed], []],
    ['a backup drive', [], [big, music], []],
  ])('%s', (_l, before, cards, ids) => {
    expect(newlyInserted(before, cards).map((c) => c.volumeId)).toEqual(ids);
  });
});

describe('how a kid and their card look', () => {
  const kid = { id: 'p1', name: 'Bea', avatar: 'owl', color: '#00A86B', signedIn: true };
  const owner = { profileId: 'p0', name: 'Ava', avatar: 'fox', color: '#FF7A00' };

  it('gives a new kid the first picture nobody has, then starts again', () => {
    expect(firstUnused(['fox', 'cat', 'owl'], ['fox', 'owl'])).toBe('cat');
    expect(firstUnused(['fox', 'cat'], ['cat', 'fox'])).toBe('fox');
  });

  it("shows a card under this computer's name for its kid", () => {
    const card = { owner, localProfileId: 'p1' } as CardView;
    expect(ownerOf(card, [kid])).toEqual({
      ...owner,
      name: 'Bea',
      avatar: 'owl',
      color: kid.color,
    });
    expect(ownerOf({ owner } as CardView, [kid])).toEqual(owner);
  });
});
