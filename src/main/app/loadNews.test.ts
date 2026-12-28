import { describe, expect, it, vi } from 'vitest';
import type { SyncOutcome } from '@shared/ipc';
import { loadNews, newsOf } from './loadNews';

const done: SyncOutcome = { status: 'done', added: 3, removed: 0, failed: [] };
const error = { code: 'timeout', message: '' } as const;
const failed = [{ title: 'One', album: 'A' }];

describe('newsOf', () => {
  it.each<[SyncOutcome, string, string]>([
    [done, 'All done!', "Ava's card is loaded."],
    [
      { ...done, failed },
      'Mostly done!',
      "Ava's card is loaded, but some songs couldn't be copied.",
    ],
    [{ status: 'card-lost' }, "Put Ava's card back in", 'It came out before loading was finished.'],
    [{ ...done, status: 'card-full' }, "Ava's card got full", 'Take something off to make room.'],
    [
      { status: 'too-big', shortByBytes: 1, removed: 0 },
      "That won't fit",
      "Ava's card needs more room. Take something off.",
    ],
    [{ status: 'card-failing' }, "Ava's card isn't working", 'Ask a grown-up to look at it.'],
    [
      { ...done, status: 'card-bad', failed },
      "Ava's card isn't working",
      'Ask a grown-up to look at it.',
    ],
    [
      { ...done, status: 'server-lost', failed: [], error },
      'Loading stopped',
      'The music computer stopped answering.',
    ],
    [
      { ...done, status: 'server-lost', failed: [], error, what: 'books' },
      'Loading stopped',
      'The audiobook computer stopped answering.',
    ],
    [
      { ...done, status: 'server-lost', failed: [], error: { ...error, code: 'unauthorized' } },
      'Loading stopped',
      'Ask a grown-up to sign you in again.',
    ],
    [
      { status: 'error', removed: 0, error },
      'Loading stopped',
      'Open Tune Loader to see what happened.',
    ],
  ])('says how it went: %o', (outcome, title, body) => {
    expect(newsOf(outcome, 'Ava')).toEqual({ title, body });
    expect(JSON.stringify(newsOf(outcome))).not.toMatch(/undefined|Ava/);
  });

  it('has nothing to say to whoever pressed Stop', () => {
    expect(newsOf({ ...done, status: 'cancelled' }, 'Ava')).toBeNull();
  });
});

describe('loadNews', () => {
  function news(watched = false) {
    const takeAway = vi.fn();
    const d = { watched: () => watched, bar: vi.fn(), show: vi.fn(() => takeAway) };
    return { ...d, takeAway, news: loadNews(d) };
  }

  it('fills the bar while loading, and takes it away at the end', () => {
    const n = news();
    n.news.progress({ phase: 'preparing', filesDone: 0, filesTotal: 0 });
    n.news.progress({ phase: 'copying', filesDone: 1, filesTotal: 2, fraction: 0.5 });
    n.news.finished({ ...done, status: 'cancelled' });
    expect(n.bar.mock.calls).toEqual([[0], [0.5], [null]]);
    expect(n.show).not.toHaveBeenCalled();
  });

  it('says nothing to someone who is looking', () => {
    const n = news(true);
    n.news.finished(done, 'Ava');
    expect(n.bar).toHaveBeenCalledWith(null);
    expect(n.show).not.toHaveBeenCalled();
  });

  it('takes old news away once, when someone looks or loading goes on', () => {
    const n = news();
    n.news.finished({ status: 'card-lost' }, 'Ava');
    expect(n.show).toHaveBeenCalledTimes(1);
    n.news.progress({ phase: 'preparing', filesDone: 0, filesTotal: 0 });
    expect(n.takeAway).toHaveBeenCalledTimes(1);
    n.news.finished(done, 'Ava');
    n.news.seen();
    n.news.seen();
    expect(n.takeAway).toHaveBeenCalledTimes(2);
  });
});
