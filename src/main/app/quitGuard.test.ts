import { describe, expect, it, vi } from 'vitest';
import { quitGuard, type QuitGuardDeps } from './quitGuard';

const tick = () => new Promise((r) => setTimeout(r, 20));

function guard(deps: Partial<QuitGuardDeps> = {}) {
  const d = {
    loading: vi.fn(() => true),
    ask: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
    quit: vi.fn(),
    ...deps,
  };
  return { ...d, guard: quitGuard(d) };
}

describe('quitGuard', () => {
  it('lets the app go when nothing is loading', () => {
    const g = guard({ loading: () => false });
    expect(g.guard.hold()).toBe(false);
    expect(g.ask).not.toHaveBeenCalled();
  });

  it('stops the load before quitting, when told to', async () => {
    let tidy: () => void = () => {};
    const g = guard({ stop: vi.fn(() => new Promise<void>((r) => (tidy = r))) });
    expect(g.guard.hold()).toBe(true);
    await tick();
    // Still tidying up: held, without asking again.
    expect(g.guard.hold()).toBe(true);
    expect(g.quit).not.toHaveBeenCalled();
    tidy();
    await tick();
    expect(g.quit).toHaveBeenCalledTimes(1);
    expect(g.guard.hold()).toBe(false);
    expect([vi.mocked(g.ask).mock.calls.length, vi.mocked(g.stop).mock.calls.length]).toEqual([
      1, 1,
    ]);
  });

  it('carries on loading when told to, and asks again next time', async () => {
    const g = guard({ ask: vi.fn(async () => false) });
    expect(g.guard.hold()).toBe(true);
    await tick();
    expect(g.guard.hold()).toBe(true);
    await tick();
    expect([
      vi.mocked(g.ask).mock.calls.length,
      vi.mocked(g.stop).mock.calls.length,
      vi.mocked(g.quit).mock.calls.length,
    ]).toEqual([2, 0, 0]);
  });

  it('shows one question at a time', () => {
    const g = guard({ ask: vi.fn(() => new Promise<boolean>(() => {})) });
    expect([g.guard.hold(), g.guard.hold()]).toEqual([true, true]);
    expect(g.ask).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<QuitGuardDeps>]>([
    ['a load that will not stop', { stop: () => new Promise<void>(() => {}), waitMs: 5 }],
    ['a load that fails to stop', { stop: () => Promise.reject(new Error('no')) }],
    ['a question that cannot be asked', { ask: () => Promise.reject(new Error('no')) }],
  ])('quits despite %s', async (_l, deps) => {
    const g = guard(deps);
    g.guard.hold();
    await tick();
    expect(g.quit).toHaveBeenCalledTimes(1);
    expect(g.guard.hold()).toBe(false);
  });

  it('never asks while the computer is shutting down', () => {
    const g = guard();
    g.guard.shutdown();
    expect(g.guard.hold()).toBe(false);
    expect(g.ask).not.toHaveBeenCalled();
  });
});
