import type { AppError, LibraryView, Result } from '@shared/ipc';

/** When to ask for the library again by itself, so that new music shows up while the app is open. */

const MINUTE = 60_000;
/** With the window open and everything well. */
export const EVERY_MS = 10 * MINUTE;
/** Back in the window, or after the source couldn't be reached. */
export const SOON_MS = MINUTE;

export interface LastAsked {
  at: number;
  /** How long the answer took: reading a big folder on a slow computer can take minutes. */
  tookMs: number;
  /** The source couldn't be reached. */
  away: boolean;
}

/** `back`: someone has just come back to the window. */
export function due(last: LastAsked, now: number, back = false): boolean {
  // At most a twentieth of the time goes into asking, but at least once an hour.
  const rest = last.away ? 0 : Math.min(20 * last.tookMs, 60 * MINUTE);
  const wait = Math.max(back || last.away ? SOON_MS : EVERY_MS, rest);
  // A clock can also be set back.
  return Math.abs(now - last.at) >= wait;
}

/** The same music, whenever it was fetched: showing it again would only be work. */
export function sameLibrary(a: LibraryView, b: LibraryView): boolean {
  const what = (v: LibraryView) => JSON.stringify({ ...v, fetchedAt: null, fresh: undefined });
  return what(a) === what(b);
}

type Answer = Result<LibraryView>;

/**
 * Keeps one kid's library up to date. It asks one question at a time, so an older answer can
 * never replace a newer one.
 */
export class LibraryKeeper {
  private last: LastAsked | null = null;
  private asking: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  /** While a card is being loaded: the source has enough to do. */
  paused = false;

  constructor(
    private readonly deps: {
      saved: () => Promise<Answer>;
      refresh: () => Promise<Answer>;
      /** `reached`: this is how it is at the source now. */
      show: (view: LibraryView, reached: boolean) => void;
      fail: (error: AppError) => void;
      now?: () => number;
    },
  ) {}

  /** What is saved first (instant), then what the source says. */
  start(): Promise<void> {
    return this.run(this.deps.saved);
  }

  /** Something was changed here, or someone wants to know: ask now, or right after this answer. */
  ask(): Promise<void> {
    if (!this.asking) return this.run();
    this.again = true;
    return this.asking;
  }

  /** Ask if it is time to. */
  look(back = false): void {
    const now = (this.deps.now ?? Date.now)();
    if (this.paused || this.asking || !this.last || !due(this.last, now, back)) return;
    void this.run();
  }

  stop(): void {
    this.stopped = true;
  }

  private run(first?: () => Promise<Answer>): Promise<void> {
    return (this.asking = this.loop(first));
  }

  private async loop(first?: () => Promise<Answer>): Promise<void> {
    try {
      let more = !first || !(await this.one(first, true)) || this.again;
      while (more && !this.stopped) {
        this.again = false;
        await this.one(this.deps.refresh);
        more = this.again;
      }
    } finally {
      this.asking = null;
    }
  }

  /** One question. True if the source itself was asked, not only what is saved here. */
  private async one(question: () => Promise<Answer>, saved = false): Promise<boolean> {
    const now = this.deps.now ?? Date.now;
    const from = now();
    const r = await question();
    if (this.stopped) return true;
    const asked = !saved || !r.ok || !!r.value.fresh;
    // A sign-in that ran out won't mend itself in a minute.
    const away = r.ok ? r.value.offline : r.error.code !== 'unauthorized';
    if (asked) this.last = { at: now(), tookMs: now() - from, away };
    if (r.ok) this.deps.show(r.value, asked && !r.value.offline && !r.value.signedOut);
    else this.deps.fail(r.error);
    return asked;
  }
}
