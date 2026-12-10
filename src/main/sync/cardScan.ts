import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** Folders we never look into or touch (PLAN §3.6). */
export const PROTECTED = new Set([
  '.offline-syncer',
  '.spotlight-v100',
  '.trashes',
  '.fseventsd',
  '.temporaryitems',
  'system volume information',
  '$recycle.bin',
  'lost.found',
  'lost+found',
]);

/**
 * Every regular file on the card: card-relative POSIX path (NFC) → size. Never follows symlinks.
 */
export async function scanCard(mount: string, maxDepth = 10): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (depth === 0) throw err; // the card itself is unreadable: let the caller see it
      return;
    }
    for (const e of entries) {
      if (depth === 0 && PROTECTED.has(e.name.toLowerCase())) continue;
      // macOS returns FAT names decomposed (NFD); manifest paths are NFC. Compare in NFC,
      // but always touch the filesystem with the real name.
      const name = e.name.normalize('NFC');
      const childRel = rel ? `${rel}/${name}` : name;
      if (e.isDirectory()) await walk(join(dir, e.name), childRel, depth + 1);
      else if (e.isFile()) {
        const st = await lstat(join(dir, e.name)).catch(() => null);
        if (st?.isFile()) out.set(childRel, st.size);
      }
    }
  };
  await walk(mount, '', 0);
  return out;
}
