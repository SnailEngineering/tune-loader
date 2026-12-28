import { describe, expect, it } from 'vitest';
import type { SyncProgressView } from '@shared/ipc';
import { onward } from './progress';

const at = (filesDone: number, filesTotal: number, fraction?: number): SyncProgressView => ({
  phase: 'copying',
  filesDone,
  filesTotal,
  fraction,
});
const start = at(0, 0);

describe('onward', () => {
  it('says what the engine says in a load from the start', () => {
    expect(onward(start, start, at(1, 4, 0.25))).toEqual(at(1, 4, 0.25));
  });

  it('counts a load that carries on from where the last got to', () => {
    const got = at(1, 4, 0.5);
    // Before there is a plan, the screen stays.
    const preparing = onward(got, got, { phase: 'preparing', filesDone: 0, filesTotal: 0 });
    expect(preparing).toMatchObject({ phase: 'preparing', filesDone: 1, filesTotal: 4 });
    expect(preparing.fraction).toBe(0.5);
    const planned = onward(got, preparing, at(0, 3, 0));
    expect(planned).toMatchObject({ filesDone: 1, filesTotal: 4, fraction: 0.5 });
    expect(onward(got, planned, at(3, 3, 1))).toMatchObject({ filesDone: 4, fraction: 1 });
  });

  it('never goes back when a failed song is tried again', () => {
    const got = at(2, 4, 0.6);
    const next = onward(got, got, at(0, 3, 0));
    expect(next).toMatchObject({ filesDone: 2, filesTotal: 4, fraction: 0.6 });
  });

  it('still counts both when only the chapters are left', () => {
    const got: SyncProgressView = { ...at(1, 4, 0.5), what: 'music' };
    const next: SyncProgressView = { ...at(0, 3, 0), what: 'books' };
    expect(onward(got, got, next).what).toBe('both');
    expect(onward(got, got, at(0, 0)).what).toBe('music');
  });
});
