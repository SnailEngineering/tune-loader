import { expect, it, vi } from 'vitest';
import { windowRescue } from './windowRescue';

const crash = { reason: 'crashed', exitCode: 5 };

function setUp(again = true) {
  const clock = { at: 0 };
  const deps = {
    reload: vi.fn(),
    ask: vi.fn(async () => again),
    quit: vi.fn(),
    log: vi.fn(),
    now: () => clock.at,
  };
  return { ...deps, clock, gone: windowRescue(deps) };
}

it('loads a crashed window again, and says so in the log', async () => {
  const r = setUp();
  await r.gone(crash);
  expect(r.reload).toHaveBeenCalledTimes(1);
  expect(r.log).toHaveBeenCalledWith('window crashed: crashed (5)');
});

it('leaves a window alone that ended as it should', async () => {
  const r = setUp();
  await r.gone({ reason: 'clean-exit', exitCode: 0 });
  expect(r.reload).not.toHaveBeenCalled();
});

it('asks when it keeps crashing, and starts counting afresh after a yes', async () => {
  const r = setUp();
  for (let i = 0; i < 3; i++) await r.gone(crash);
  expect(r.ask).toHaveBeenCalledTimes(1);
  expect(r.reload).toHaveBeenCalledTimes(3);
  await r.gone(crash);
  expect(r.ask).toHaveBeenCalledTimes(1);
});

it('quits after a no', async () => {
  const r = setUp(false);
  for (let i = 0; i < 3; i++) await r.gone(crash);
  expect(r.quit).toHaveBeenCalledTimes(1);
  expect(r.reload).toHaveBeenCalledTimes(2);
});

it('never asks about crashes that are far apart', async () => {
  const r = setUp();
  for (let i = 0; i < 6; i++) {
    await r.gone(crash);
    r.clock.at += 40_000;
  }
  expect(r.ask).not.toHaveBeenCalled();
});
