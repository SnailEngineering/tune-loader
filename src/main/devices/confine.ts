import { existsSync, type Stats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Write confinement (PLAN §3.6): every path the engine writes or deletes must resolve inside
 * one of the allowed roots on the card. Checked lexically AND after resolving symlinks on the
 * deepest existing ancestor, so a symlink on the card can't redirect writes elsewhere.
 */

export class ConfinementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfinementError';
  }
}

function lexicallyInside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

/** Card-relative POSIX path → absolute path under the mount, rejecting anything odd. */
export function cardPath(mount: string, relPosix: string): string {
  if (
    !relPosix ||
    relPosix.startsWith('/') ||
    relPosix.includes('\\') ||
    /^[A-Za-z]:/.test(relPosix)
  ) {
    throw new ConfinementError(`not a card-relative path: ${relPosix}`);
  }
  const parts = relPosix.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '' || p.includes('\0'))) {
    throw new ConfinementError(`unsafe path segment in: ${relPosix}`);
  }
  return join(mount, ...parts);
}

/**
 * What is at `abs`, or null if there is surely nothing. A card that is out or failing throws:
 * a file that can't be looked at is still there.
 */
export async function lookAt(mount: string, abs: string): Promise<Stats | null> {
  try {
    return await lstat(abs);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if ((code === 'ENOENT' || code === 'ENOTDIR') && existsSync(mount)) return null;
    throw err;
  }
}

async function deepestExisting(p: string): Promise<string> {
  let cur = p;
  for (;;) {
    try {
      return await realpath(cur);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) throw new ConfinementError(`no existing ancestor for ${p}`);
      cur = parent;
    }
  }
}

/**
 * Throw unless `target` is strictly inside one of `allowedRoots` (absolute paths on the card),
 * both lexically and with symlinks resolved.
 */
export async function assertInside(allowedRoots: readonly string[], target: string): Promise<void> {
  const abs = resolve(target);
  const lexRoot = allowedRoots.map((r) => resolve(r)).find((r) => lexicallyInside(r, abs));
  if (!lexRoot) throw new ConfinementError(`${abs} is outside the allowed card folders`);
  const [realRoot, realTarget] = await Promise.all([
    deepestExisting(lexRoot),
    deepestExisting(abs),
  ]);
  const rel = relative(realRoot, realTarget);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new ConfinementError(`${abs} escapes ${lexRoot} via a symlink`);
  }
}
