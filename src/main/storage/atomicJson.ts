import { constants } from 'node:fs';
import { copyFile, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Crash-safe JSON persistence (PLAN §3.3, §5.7): used for settings in userData and for the
 * card manifest. Write order: `<path>.tmp` (fsync) → copy current to `<path>.bak` → rename tmp
 * over `<path>` → fsync the directory. A crash at any point leaves at least one valid copy.
 */

export interface AtomicWriteOptions {
  /** Keep the previous version as `<path>.bak` before replacing it. Default true. */
  backup?: boolean;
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
  const { backup = true, beforeRename } = options;
  await writeDurable(tmpPath(path), json);

  if (backup) {
    try {
      await copyFile(path, bakPath(path));
      const bak = await open(bakPath(path), 'r+');
      try {
        await bak.sync();
      } finally {
        await bak.close();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  await beforeRename?.();
  await rename(tmpPath(path), path);
  await fsyncDir(dirname(path));
}

export type ReadSource = 'primary' | 'backup' | 'tmp';

export interface ReadResult<T> {
  value: T;
  from: ReadSource;
}

/**
 * Read `<path>`, falling back to `<path>.bak` then `<path>.tmp`. Each candidate must parse as
 * JSON and pass `parse` (e.g. a zod schema's `.parse`). Returns null if no candidate is valid.
 */
export async function readJsonWithFallback<T>(
  path: string,
  parse: (raw: unknown) => T,
): Promise<ReadResult<T> | null> {
  const candidates: [ReadSource, string][] = [
    ['primary', path],
    ['backup', bakPath(path)],
    ['tmp', tmpPath(path)],
  ];
  for (const [from, candidate] of candidates) {
    let text: string;
    try {
      text = await readFile(candidate, 'utf8');
    } catch {
      continue;
    }
    try {
      return { value: parse(JSON.parse(text)), from };
    } catch {
      continue;
    }
  }
  return null;
}

/** Remove a leftover tmp file (e.g. after a successful recovery). */
export async function removeTmp(path: string): Promise<void> {
  await unlink(tmpPath(path)).catch(() => undefined);
}
