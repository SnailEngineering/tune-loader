import { describe, expect, it, vi } from 'vitest';
import type { TuneLoaderApi } from '@shared/ipc';
import { onLocked, pinAgain } from './pinAgain';

const locked = { ok: false, error: { code: 'parent-locked', message: '' } };
const done = { ok: true, value: null };

function setup() {
  let open = false;
  const editKid = vi.fn(async () => (open ? done : locked));
  const stop = () => {};
  const api = pinAgain({
    editKid,
    parentStatus: async () => ({ pinSet: true }),
    onSyncEvent: () => stop,
  } as unknown as TuneLoaderApi);
  return { api, editKid, stop, unlock: () => (open = true) };
}

describe('pinAgain', () => {
  it('asks for the PIN, then sends the same call again', async () => {
    const { api, editKid, unlock } = setup();
    const off = onLocked(async () => unlock());
    expect(await api.editKid('p', { name: 'Ava' } as never)).toEqual(done);
    expect(editKid.mock.calls).toEqual([
      ['p', { name: 'Ava' }],
      ['p', { name: 'Ava' }],
    ]);
    off();
  });

  it('says no when the grown-up gives up, or no grown-up screen is there', async () => {
    const { api, editKid } = setup();
    const off = onLocked(async () => false);
    expect(await api.editKid('p', {} as never)).toEqual(locked);
    off();
    expect(await api.editKid('p', {} as never)).toEqual(locked);
    expect(editKid).toHaveBeenCalledTimes(2);
  });

  it('shows one pad for several calls', async () => {
    const { api, unlock } = setup();
    let enter = () => {};
    const show = vi.fn(() => new Promise<boolean>((r) => (enter = () => r(unlock()))));
    const off = onLocked(show);
    const calls = [api.editKid('a', {} as never), api.editKid('b', {} as never)];
    await vi.waitFor(() => expect(show).toHaveBeenCalled());
    enter();
    expect(await Promise.all(calls)).toEqual([done, done]);
    expect(show).toHaveBeenCalledTimes(1);
    off();
  });

  it('leaves other answers and subscriptions alone', async () => {
    const { api, stop } = setup();
    expect(await api.parentStatus()).toEqual({ pinSet: true });
    expect(api.onSyncEvent(() => {})).toBe(stop);
  });
});
