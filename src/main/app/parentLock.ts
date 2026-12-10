import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Settings } from '@shared/schemas/settings';

/**
 * The grown-ups PIN (PLAN Phase 5): scrypt-hashed in settings, never stored in plain text.
 * Five wrong tries lock entry for 60 s. A correct PIN unlocks grown-up actions for 10 minutes
 * (or until the grown-up presses Done). Enforced in main, so the renderer can't skip it.
 */

export const PIN_PATTERN = /^\d{4,8}$/;
const MAX_TRIES = 5;
const LOCKOUT_MS = 60_000;
const UNLOCK_MS = 10 * 60_000;
const PARAMS = { N: 16384, r: 8, p: 1 } as const;

type PinHash = NonNullable<Settings['pin']>;

function derive(pin: string, salt: Buffer, params: { N: number; r: number; p: number }) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(pin, salt, 32, { ...params, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

export async function hashPin(pin: string): Promise<PinHash> {
  const salt = randomBytes(16);
  const hash = await derive(pin, salt, PARAMS);
  return {
    algo: 'scrypt',
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
    ...PARAMS,
  };
}

export async function verifyPin(pin: string, stored: PinHash): Promise<boolean> {
  const expected = Buffer.from(stored.hash, 'base64');
  const got = await derive(pin, Buffer.from(stored.salt, 'base64'), stored);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export class ParentLockedError extends Error {
  constructor() {
    super('Grown-ups only: enter the PIN first');
    this.name = 'ParentLockedError';
  }
}

export interface ParentStatus {
  pinSet: boolean;
  unlocked: boolean;
  /** > 0 while too many wrong tries keep the PIN pad closed. */
  lockedForMs: number;
}

export class ParentLock {
  private failures = 0;
  private lockedUntil = 0;
  private unlockedUntil = 0;

  constructor(
    private readonly pin: () => PinHash | null,
    private readonly savePin: (pin: PinHash | null) => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  status(): ParentStatus {
    const t = this.now();
    const pinSet = !!this.pin();
    return {
      pinSet,
      unlocked: !pinSet || t < this.unlockedUntil,
      lockedForMs: Math.max(0, this.lockedUntil - t),
    };
  }

  /** Throws unless no PIN is set or the grown-up unlocked recently. */
  require(): void {
    if (!this.status().unlocked) throw new ParentLockedError();
  }

  async unlock(pin: string): Promise<ParentStatus> {
    const stored = this.pin();
    if (!stored) return this.status();
    if (this.now() < this.lockedUntil) return this.status();
    if (PIN_PATTERN.test(pin) && (await verifyPin(pin, stored))) {
      this.failures = 0;
      this.unlockedUntil = this.now() + UNLOCK_MS;
    } else if (++this.failures >= MAX_TRIES) {
      this.failures = 0;
      this.lockedUntil = this.now() + LOCKOUT_MS;
    }
    return this.status();
  }

  lock(): void {
    this.unlockedUntil = 0;
  }

  /** Set or change the PIN (grown-ups only once one exists); null removes it. */
  async setPin(pin: string | null): Promise<void> {
    this.require();
    if (pin !== null && !PIN_PATTERN.test(pin)) throw new Error('The PIN must be 4 to 8 digits');
    await this.savePin(pin === null ? null : await hashPin(pin));
    // Stay unlocked for the rest of this visit to the grown-ups screen.
    this.unlockedUntil = pin === null ? 0 : this.now() + UNLOCK_MS;
  }
}
