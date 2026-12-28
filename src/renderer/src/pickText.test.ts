import { describe, expect, it } from 'vitest';
import type { CardContentsView, CardSelectionView, PickSize } from '@shared/ipc';
import {
  biggestFirst,
  finishHint,
  loadLabel,
  pickLine,
  pickSize,
  sharedLine,
  takeOutQuestion,
  wontFit,
} from './pickText';

const pick = (over: Partial<CardSelectionView>): CardSelectionView => ({
  key: 'jellyfin:s:MusicAlbum:a',
  type: 'MusicAlbum',
  id: 'a',
  name: 'A',
  filesOnCard: 3,
  pending: null,
  unavailable: false,
  ...over,
});
const card = (selections: CardSelectionView[], over: Partial<CardContentsView> = {}) =>
  ({
    selections,
    pendingChanges: selections.filter((s) => s.pending).length,
    interrupted: false,
    ...over,
  }) as CardContentsView;

describe('pickLine', () => {
  it.each([
    [{}, '3 songs'],
    // Left from music the kid stopped using, or from whoever had the card before.
    [{ unused: true }, '3 songs · from other music'],
    [{ unused: true, filesOnCard: 2, songs: 4 }, '2 of 4 songs · from other music'],
    [{ unused: true, filesOnCard: 0, songs: undefined }, 'Never loaded · from other music'],
    [{ pending: 'add' }, 'Waiting to load'],
    [{ pending: 'remove' }, 'Coming off'],
    [{ pending: 'update' }, 'Changed · Load to update'],
    [{ pending: 'finish', filesOnCard: 2, songs: 4 }, '2 of 4 songs · Not finished'],
    [{ pending: 'finish', songs: 4, failedSongs: 1 }, "3 of 4 songs · 1 couldn't be copied"],
    [{ pending: 'finish', filesOnCard: 5, songs: 4 }, '4 songs · Not finished'],
  ] as const)('%o', (over, line) => {
    expect(pickLine(pick(over))).toBe(line);
  });
});

describe('pickSize and sharedLine', () => {
  const sized = (bytes: number, is: PickSize['is'], shared: PickSize['shared']) =>
    pick({ size: { bytes, is, shared } });
  it.each([
    [pick({}), null, null],
    [sized(84e6, 'exact', 'none'), '84 MB', null],
    [sized(1.2e9, 'about', 'none'), 'about 1.2 GB', null],
    [sized(84e6, 'up-to', 'some'), 'up to 84 MB', 'some in other picks too'],
    [sized(5e5, 'up-to', 'none'), 'less than 1 MB', null],
    [sized(0, 'exact', 'all'), null, 'all in other picks too'],
    [{ ...sized(0, 'exact', 'all'), type: 'Audio' as const }, null, 'in another pick too'],
  ])('%o', (s, bytes, shared) => {
    expect(pickSize(s)).toBe(bytes);
    expect(sharedLine(s)).toBe(shared);
  });

  it('sorts the biggest first, and the unknown last', () => {
    const [a, b, c] = [undefined, 5e6, 9e6].map((bytes, i) => ({
      ...(bytes ? sized(bytes, 'exact', 'none') : pick({})),
      key: String(i),
    }));
    expect(biggestFirst([a!, b!, c!])).toEqual(['2', '1', '0']);
  });
});

describe('loadLabel', () => {
  const finish = pick({ pending: 'finish' });
  it('says finish only when that is all there is to do', () => {
    expect(loadLabel(card([finish, pick({})]))).toBe('🚀 Finish loading');
    expect(loadLabel(card([finish, pick({ pending: 'add' })]))).toBe('🚀 Load my card (2)');
    expect(loadLabel(card([finish], { pendingChanges: 2 }))).toBe('🚀 Load my card (2)');
  });
  it('is gone when there is nothing to do', () => {
    expect(loadLabel(card([pick({})]))).toBeNull();
    expect(loadLabel(card([], { interrupted: true }))).toBe('🚀 Finish loading');
  });
});

describe('finishHint', () => {
  it('names the button that is there', () => {
    const finish = pick({ pending: 'finish' });
    expect(finishHint(card([finish]))).toContain('Press Finish loading.');
    expect(finishHint(card([finish, pick({ pending: 'add' })]))).toContain('Press Load my card.');
  });
});

describe('takeOutQuestion', () => {
  it('says what is still waiting', () => {
    expect(takeOutQuestion('additions')).toBe("You picked things that aren't on your card yet.");
    expect(takeOutQuestion('removals')).toBe('Some music is still waiting to come off your card.');
    expect(takeOutQuestion('both')).toBe("Your card isn't up to date yet.");
  });
});

describe('wontFit', () => {
  it('names what was refused', () => {
    expect(wontFit('Rockets')).toBe("“Rockets” won't fit on your card! Take something off first.");
  });
  it('cuts a very long name, and still says the rest', () => {
    expect(wontFit('a'.repeat(60))).toBe(
      `“${'a'.repeat(39)}…” won't fit on your card! Take something off first.`,
    );
  });
});
