import { constants } from 'node:fs';
import { copyFile, open, readdir, readFile, rename, rm, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/**
 * Crash-safe JSON persistence (PLAN §3.3, §5.7): used for settings in userData and for the
 * card manifest. Write order: `<path>.tmp` (fsync) → copy current to `<path>.bak` → rename tmp
 * over `<path>` → fsync the directory. A crash at any point leaves at least one valid copy.
 */

export interface AtomicWriteOptions {
  /** Keep the previous version as `<path>.bak` before replacing it. Default true. */
  backup?: boolean;
  /**
   * For files nobody can make again: what this can't parse is first put by as
   * `<name>.unreadable-<date>.json`. If that fails, nothing is written. Not for secrets.
   */
  keepUnreadable?: (raw: unknown) => unknown;
  /** With `keepUnreadable`: it couldn't be read before, so put by what is there even if it can be now. */
  startOver?: boolean;
  /** Test hook: called after the tmp file is durable, before the rename. */
  beforeRename?: () => void | Promise<void>;
}

export const tmpPath = (p: string): string => `${p}.tmp`;
export const bakPath = (p: string): string => `${p}.bak`;

async function writeDurable(path: string, contents: string): Promise<void> {
  const handle = await open(path, 'w');
  try {
    await handle.writeFile(contents, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function fsyncDir(dir: string): Promise<void> {
  // Directories can't be opened for fsync on Windows; best effort elsewhere.
  if (process.platform === 'win32') return;
  try {
    const handle = await open(dir, constants.O_RDONLY);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    /* some filesystems (e.g. FAT on macOS) reject directory fsync; the file fsync still holds */
  }
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

async function copyDurable(from: string, to: string): Promise<void> {
  await copyFile(from, to);
  const handle = await open(to, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The last write per file: two at once would fight over the same `.tmp`. */
const writing = new Map<string, Promise<void>>();

export function atomicWriteJson(
  path: string,
  data: unknown,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const json = `${JSON.stringify(data, null, 2)}\n`;
  const previous = writing.get(path) ?? Promise.resolve();
  const mine = previous.catch(() => undefined).then(() => replaceFile(path, json, options));
  writing.set(path, mine);
  const done = () => {
    if (writing.get(path) === mine) writing.delete(path);
  };
  mine.then(done, done);
  return mine;
}

async function replaceFile(path: string, json: string, options: AtomicWriteOptions): Promise<void> {
  const { backup = true, beforeRename, keepUnreadable, startOver = false } = options;
  const replaced = !!keepUnreadable && (await putBy(path, keepUnreadable, startOver));
  await writeDurable(tmpPath(path), json);

  // What was put by must not take the place of a good backup.
  if (backup && !replaced) {
    try {
      await copyDurable(path, bakPath(path));
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }

  await beforeRename?.();
  await rename(tmpPath(path), path);
  await fsyncDir(dirname(path));
}

/** How many dates of unreadable files are kept. */
const KEPT = 3;

/** Whether the file holds what it should; null if there is none. Throws if it can't be opened. */
async function holds(path: string, parse: (raw: unknown) => unknown): Promise<boolean | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  try {
    parse(JSON.parse(text));
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy the file, and its backup, to a dated name if they are no good, or both if `all`. True if
 * the file was put by.
 */
async function putBy(
  path: string,
  parse: (raw: unknown) => unknown,
  all: boolean,
): Promise<boolean> {
  const unwanted = (good: boolean | null) => good === false || (all && good === true);
  const good = await holds(path, parse);
  if (good && !all) return false;
  const dir = dirname(path);
  const start = `${basename(path, '.json')}.unreadable-`;
  const date = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
  if (unwanted(good)) await copyDurable(path, join(dir, `${start}${date}.json`));
  if (unwanted(await holds(bakPath(path), parse)))
    await copyDurable(bakPath(path), join(dir, `${start}${date}.bak.json`));
  const names = (await readdir(dir).catch(() => [])).filter((n) => n.startsWith(start));
  const dateOf = (name: string) => name.slice(start.length).split('.')[0]!;
  const newest = [...new Set(names.map(dateOf))].sort().slice(-KEPT);
  for (const name of names)
    if (!newest.includes(dateOf(name)))
      await rm(join(dir, name), { force: true }).catch(() => undefined);
  return unwanted(good);
}

export type ReadSource = 'primary' | 'backup' | 'tmp';

export interface ReadResult<T> {
  value: T;
  from: ReadSource;
}

/**
 * `err`: a file couldn't be opened, so what is in it may be fine. With `ok`, what was read is
 * from a file that comes after it, and may be older.
 */
export type JsonRead<T> =
  | ({ state: 'ok'; err?: unknown } & ReadResult<T>)
  | { state: 'missing' }
  | { state: 'unreadable'; err?: unknown };

/**
 * Read `<path>`, falling back to `<path>.bak` then `<path>.tmp`. Each candidate must parse as
 * JSON and pass `parse` (e.g. a zod schema's `.parse`). `unreadable`: there is a file, but none
 * that will do, so what was in it is lost. A first write cut short leaves only a bad `.tmp`: that
 * is `missing`, as nothing was ever saved.
 */
export async function readJson<T>(path: string, parse: (raw: unknown) => T): Promise<JsonRead<T>> {
  let state: 'missing' | 'unreadable' = 'missing';
  let notOpened: unknown;
  const candidates: [ReadSource, string][] = [
    ['primary', path],
    ['backup', bakPath(path)],
    ['tmp', tmpPath(path)],
  ];
  for (const [from, candidate] of candidates) {
    let text: string;
    try {
      text = await readFile(candidate, 'utf8');
    } catch (err) {
      if (from !== 'tmp' && !isMissing(err)) {
        state = 'unreadable';
        notOpened ??= err;
      }
      continue;
    }
    try {
      return { state: 'ok', value: parse(JSON.parse(text)), from, err: notOpened };
    } catch {
      if (from !== 'tmp') state = 'unreadable';
    }
  }
  return state === 'missing' ? { state } : { state, err: notOpened };
}

/** The same for files that can be made again: null if there is none that will do. */
export async function readJsonWithFallback<T>(
  path: string,
  parse: (raw: unknown) => T,
): Promise<ReadResult<T> | null> {
  const read = await readJson(path, parse);
  return read.state === 'ok' ? { value: read.value, from: read.from } : null;
}

/** Remove a leftover tmp file (e.g. after a successful recovery). */
export async function removeTmp(path: string): Promise<void> {
  await unlink(tmpPath(path)).catch(() => undefined);
}
