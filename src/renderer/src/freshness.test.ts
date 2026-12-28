import { describe, expect, it, vi } from 'vitest';
import type { AppError, LibraryView, Result } from '@shared/ipc';
import { due, EVERY_MS, LibraryKeeper, sameLibrary, SOON_MS } from './freshness';

const view = (over: Partial<LibraryView> = {}): LibraryView => ({
  profileId: 'p',
  fetchedAt: '2026-12-28T00:00:00Z',
  offline: false,
  albums: [],
  artists: [],
  playlists: [],
  ...over,
});
const ok = (over?: Partial<LibraryView>): Result<LibraryView> => ({ ok: true, value: view(over) });
const no = (code: AppError['code']): Result<LibraryView> => ({
  ok: false,
  error: { code, message: '' },
});

describe('due', () => {
  const MIN = 60_000;
  const well = { at: 0, tookMs: 500, away: false };
  it.each([
    ['open and well', well, EVERY_MS, false, true],
    ['not yet', well, EVERY_MS - 1, false, false],
    ['back in the window', well, SOON_MS, true, true],
    ['only just looked away', well, SOON_MS - 1, true, false],
    ['the source was away', { ...well, away: true }, SOON_MS, false, true],
    ['a slow folder rests longer', { ...well, tookMs: MIN }, 19 * MIN, true, false],
    ['a slow folder', { ...well, tookMs: MIN }, 20 * MIN, false, true],
    ['a very slow one, once an hour', { ...well, tookMs: 30 * MIN }, 60 * MIN, false, true],
    ['away after a long wait', { ...well, tookMs: MIN, away: true }, SOON_MS, false, true],
    ['the clock was set back', { ...well, at: 90 * MIN }, 0, false, true],
  ])('%s', (_, last, now, back, want) => expect(due(last, now, back)).toBe(want));
});

describe('sameLibrary', () => {
  it('looks at what is in it, not at when it was fetched', () => {
    expect(sameLibrary(view(), view({ fetchedAt: null, fresh: true }))).toBe(true);
    expect(sameLibrary(view(), view({ offline: true }))).toBe(false);
  });
});

describe('LibraryKeeper', () => {
  function keeper(saved = ok()) {
    let time = 0;
    const answers: ((r: Result<LibraryView>) => void)[] = [];
    const shown: [string | null, boolean][] = [];
    const deps = {
      saved: vi.fn(async () => saved),
      refresh: vi.fn(() => new Promise<Result<LibraryView>>((r) => answers.push(r))),
      show: (v: LibraryView, reached: boolean) => void shown.push([v.fetchedAt, reached]),
      fail: vi.fn(),
      now: () => time,
    };
    const answer = async (r = ok()) => {
      answers.shift()!(r);
      await new Promise((r) => setTimeout(r));
    };
    return { k: new LibraryKeeper(deps), deps, shown, answer, pass: (ms: number) => (time += ms) };
  }
  const settle = () => new Promise((r) => setTimeout(r));

  it('shows what is saved, then what the source says', async () => {
    const { k, shown, answer } = keeper(ok({ fetchedAt: 'old' }));
    void k.start();
    await settle();
    expect(shown).toEqual([['old', false]]);
    await answer(ok({ fetchedAt: 'new' }));
    expect(shown[1]).toEqual(['new', true]);
  });

  it('does not ask twice when nothing was saved, or when that failed', async () => {
    const first = keeper(ok({ fresh: true }));
    await first.k.start();
    expect(first.shown).toEqual([['2026-12-28T00:00:00Z', true]]);
    const failing = keeper(no('unreachable'));
    await failing.k.start();
    expect(failing.deps.fail).toHaveBeenCalledTimes(1);
    for (const { deps } of [first, failing]) expect(deps.refresh).not.toHaveBeenCalled();
    // It mends by itself.
    failing.pass(SOON_MS);
    failing.k.look();
    expect(failing.deps.refresh).toHaveBeenCalledTimes(1);
  });

  it('asks once at a time, and again after a change made meanwhile', async () => {
    const { k, deps, answer, pass } = keeper(ok({ fresh: true }));
    await k.start();
    pass(EVERY_MS);
    k.look();
    k.look();
    expect(deps.refresh).toHaveBeenCalledTimes(1);
    const changed = k.ask();
    void k.ask();
    expect(deps.refresh).toHaveBeenCalledTimes(1);
    await answer();
    expect(deps.refresh).toHaveBeenCalledTimes(2);
    await answer();
    await changed;
    expect(deps.refresh).toHaveBeenCalledTimes(2);
  });

  it('keeps quiet while a card is loaded, and once it has been stopped', async () => {
    const { k, deps, shown, answer, pass } = keeper(ok({ fresh: true }));
    await k.start();
    pass(EVERY_MS);
    k.paused = true;
    k.look(true);
    expect(deps.refresh).not.toHaveBeenCalled();
    k.paused = false;
    k.look();
    k.stop();
    await answer();
    expect(shown).toHaveLength(1);
  });

  it('does not keep asking every minute for a sign-in that ran out', async () => {
    const { k, deps, pass } = keeper(no('unauthorized'));
    await k.start();
    pass(SOON_MS);
    k.look();
    expect(deps.refresh).not.toHaveBeenCalled();
  });
});
