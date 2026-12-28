import { describe, expect, it, vi } from 'vitest';
import type { SyncOutcome, SyncProgressView } from '@shared/ipc';

vi.stubGlobal('window', { api: {} });
const { couldNotCopy, failedReason, gotDone, lastLoadSummary, loadingNow, progressLines } =
  await import('./loadText');

const failed = (n: number) =>
  ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']
    .slice(0, n)
    .map((title) => ({ title, album: 'Album' }));

describe('couldNotCopy', () => {
  it.each([
    [1, 'One'],
    [2, 'One and Two'],
    [5, 'One, Two, Three, Four and Five'],
    [8, 'One, Two, Three, Four, Five and 3 more'],
  ])('names up to five of %i songs', (n, list) => {
    expect(couldNotCopy(failed(n))).toBe(`Couldn't copy: ${list}. You can try again from My card.`);
  });
});

describe('gotDone', () => {
  it('says what was added and taken off, and nothing when nothing was', () => {
    expect(gotDone({ added: 0, removed: 0 })).toEqual([]);
    expect(gotDone({ added: 2, removed: 4, what: 'music' })).toEqual([
      '2 songs made it onto your card.',
      '4 taken off.',
    ]);
    expect(gotDone({ added: 0, removed: 4 })).toEqual(['4 taken off.']);
    expect(gotDone({ removed: 1 })).toEqual(['1 taken off.']);
  });
});

describe('lastLoadSummary', () => {
  const done = (n: number): SyncOutcome => ({
    status: 'done',
    added: 1,
    removed: 0,
    failed: failed(n),
  });

  it('says how it went', () => {
    expect(lastLoadSummary(null)).toBe('Nothing has been loaded since Tune Loader started.');
    expect(lastLoadSummary(done(0))).toBe('Last load: all fine.');
    expect(lastLoadSummary(done(1))).toBe("Last load: 1 song couldn't be copied.");
    expect(lastLoadSummary(done(2))).toBe("Last load: 2 songs couldn't be copied.");
    expect(
      lastLoadSummary({
        status: 'error',
        removed: 0,
        error: { code: 'unauthorized', message: 'x' },
      }),
    ).toBe("Last load: the server no longer accepts this kid's sign-in.");
  });

  it('gives a reason for a song', () => {
    expect(failedReason('convert-failed')).toBe("couldn't be converted");
    expect(failedReason('server-error')).toBe("the download didn't work");
    expect(failedReason(undefined)).toBe("the download didn't work");
  });
});

describe('progressLines', () => {
  const at = (over: Partial<SyncProgressView>) =>
    progressLines({ phase: 'copying', filesDone: 3, filesTotal: 12, ...over });

  it('counts songs', () => {
    expect(at({})).toEqual(['3 of 12 songs']);
    expect(at({ filesDone: 0, filesTotal: 1 })).toEqual(['0 of 1 song']);
    expect(at({ filesTotal: 0 })).toEqual([]);
  });

  it('says which song is being fetched, and how much of a big one has arrived', () => {
    const fetching = { phase: 'downloading' } as const;
    expect(at(fetching)).toEqual(['3 of 12 songs', 'Getting song 4 ready']);
    expect(at({ ...fetching, fetchedBytes: 20e6 })[1]).toBe('Getting song 4 ready');
    expect(at({ ...fetching, fetchedBytes: 120e6 })[1]).toBe(
      'Getting song 4 ready · 120 MB so far',
    );
    expect(at({ ...fetching, filesDone: 12 })).toEqual(['12 of 12 songs']);
  });

  it('counts chapters for books, and both when there are both', () => {
    const fetching = { phase: 'downloading' } as const;
    expect(at({ ...fetching, what: 'books' })).toEqual([
      '3 of 12 chapters',
      'Getting chapter 4 ready',
    ]);
    expect(at({ ...fetching, what: 'both' })).toEqual([
      '3 of 12 songs and chapters',
      'Getting the next one ready',
    ]);
  });
});

describe('loadingNow', () => {
  const now = (over: Partial<SyncProgressView>) =>
    loadingNow({ phase: 'downloading', filesDone: 0, filesTotal: 2, ...over });
  const current = { title: 'T', album: 'A' };

  it('is about music, or books', () => {
    expect(loadingNow(null)).toEqual({ title: 'Getting ready…', picture: '🚀', book: false });
    expect(now({ what: 'music' })).toMatchObject({ title: 'Fetching music…', picture: '🚀' });
    expect(now({ what: 'books' })).toMatchObject({
      title: 'Fetching your audiobook…',
      picture: '📚',
    });
    expect(now({ what: 'books', phase: 'checking' })).toMatchObject({
      title: 'Checking your card…',
      picture: '📚',
    });
  });

  it('follows what is loading now when there are both', () => {
    expect(now({ what: 'both', current: { ...current, book: true } }).picture).toBe('📚');
    expect(now({ what: 'both', current: { ...current, book: false } }).picture).toBe('🚀');
    expect(now({ what: 'both' }).picture).toBe('🚀');
  });
});
