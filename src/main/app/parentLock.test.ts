import { describe, expect, it } from 'vitest';
import type { Settings } from '@shared/schemas/settings';
import { hashPin, ParentLock, ParentLockedError, verifyPin } from './parentLock';

function setup() {
  let stored: Settings['pin'] = null;
  let t = 1_000_000;
  const lock = new ParentLock(
    () => stored,
    async (p) => {
      stored = p;
    },
    () => t,
  );
  return { lock, stored: () => stored, advance: (ms: number) => (t += ms) };
}

describe('PIN hashing', () => {
  it('never stores the PIN and verifies with scrypt', async () => {
    const h = await hashPin('2468');
    expect(JSON.stringify(h)).not.toContain('2468');
    expect(h.algo).toBe('scrypt');
    expect(await verifyPin('2468', h)).toBe(true);
    expect(await verifyPin('2469', h)).toBe(false);
    expect((await hashPin('2468')).salt).not.toBe(h.salt);
  });
});

describe('ParentLock', () => {
  it('is open until a PIN is set, then needs it', async () => {
    const { lock } = setup();
    expect(lock.status()).toEqual({ pinSet: false, unlocked: true, lockedForMs: 0 });
    await lock.setPin('1234');
    expect(lock.status().unlocked).toBe(true); // stays open for this visit
    lock.lock();
    expect(() => lock.require()).toThrow(ParentLockedError);
    expect((await lock.unlock('1234')).unlocked).toBe(true);
    lock.require();
  });

  it('rejects malformed PINs', async () => {
    const { lock } = setup();
    await expect(lock.setPin('12')).rejects.toThrow(/4 to 8 digits/);
    await expect(lock.setPin('12ab')).rejects.toThrow(/4 to 8 digits/);
  });

  it('5 wrong tries lock the pad for 60 s, even for the right PIN', async () => {
    const { lock, advance } = setup();
    await lock.setPin('1234');
    lock.lock();
    for (let i = 0; i < 4; i++) expect((await lock.unlock('0000')).lockedForMs).toBe(0);
    expect((await lock.unlock('0000')).lockedForMs).toBe(60_000);
    expect((await lock.unlock('1234')).unlocked).toBe(false);
    advance(60_001);
    expect((await lock.unlock('1234')).unlocked).toBe(true);
  });

  it('unlocking lasts 10 minutes', async () => {
    const { lock, advance } = setup();
    await lock.setPin('1234');
    advance(10 * 60_000 + 1);
    expect(lock.status().unlocked).toBe(false);
  });

  it('changing or removing the PIN needs the old one', async () => {
    const { lock, stored } = setup();
    await lock.setPin('1234');
    lock.lock();
    await expect(lock.setPin('9999')).rejects.toBeInstanceOf(ParentLockedError);
    await lock.unlock('1234');
    await lock.setPin(null);
    expect(stored()).toBeNull();
    expect(lock.status()).toEqual({ pinSet: false, unlocked: true, lockedForMs: 0 });
  });
});
