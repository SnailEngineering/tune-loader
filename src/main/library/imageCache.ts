import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Disk cache for cover art behind the jfimg:// protocol (PLAN Phase 1 "`jfimg://` image
 * protocol with disk cache and LRU cap"). Keyed by item ID + image tag + size, so a changed
 * cover (new tag) is a new entry. LRU by mtime (touched on every hit), pruned to `maxBytes`.
 */

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};
const EXT_FOR = Object.fromEntries(Object.entries(TYPES).map(([ext, type]) => [type, ext]));

export interface CachedImage {
  bytes: Buffer;
  contentType: string;
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);

export class ImageCache {
  constructor(
    private readonly dir: string,
    private readonly maxBytes = 300 * 1024 * 1024,
  ) {}

  key(itemId: string, tag: string | undefined, size: number): string {
    return `${safe(itemId)}-${safe(tag ?? 'none')}-${size}`;
  }

  async get(key: string): Promise<CachedImage | null> {
    for (const [ext, contentType] of Object.entries(TYPES)) {
      const file = join(this.dir, `${key}.${ext}`);
      try {
        const bytes = await readFile(file);
        const now = new Date();
        await utimes(file, now, now).catch(() => undefined);
        return { bytes, contentType };
      } catch {
        /* try next extension */
      }
    }
    return null;
  }

  async put(key: string, bytes: Buffer, contentType: string): Promise<void> {
    const ext = EXT_FOR[contentType.split(';')[0]!.trim().toLowerCase()];
    if (!ext) return; // never cache non-images
    await mkdir(this.dir, { recursive: true });
    const tmp = join(this.dir, `${key}.${ext}.tmp`);
    await writeFile(tmp, bytes);
    await rename(tmp, join(this.dir, `${key}.${ext}`));
  }

  /** Delete least-recently-used files until the cache fits in `maxBytes`. */
  async prune(): Promise<{ removed: number; bytes: number }> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return { removed: 0, bytes: 0 };
    }
    const files = (
      await Promise.all(
        names.map(async (name) => {
          const st = await stat(join(this.dir, name)).catch(() => null);
          return st?.isFile() ? { name, size: st.size, mtime: st.mtimeMs } : null;
        }),
      )
    ).filter((f): f is { name: string; size: number; mtime: number } => !!f);
    let total = files.reduce((n, f) => n + f.size, 0);
    let removed = 0;
    for (const f of files.sort((a, b) => a.mtime - b.mtime)) {
      if (total <= this.maxBytes) break;
      await unlink(join(this.dir, f.name)).catch(() => undefined);
      total -= f.size;
      removed++;
    }
    return { removed, bytes: total };
  }
}

/** Parse `jfimg://cover/<itemId>?tag=..&size=..`; size is clamped to a few buckets. */
export function parseCoverUrl(url: string): { itemId: string; tag?: string; size: number } | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'jfimg:' || u.hostname !== 'cover') return null;
    const itemId = decodeURIComponent(u.pathname.replace(/^\//, ''));
    if (!/^[A-Za-z0-9-]{1,64}$/.test(itemId)) return null;
    const requested = Number(u.searchParams.get('size') ?? 300);
    const size = [100, 200, 300, 500, 800].find((b) => b >= requested) ?? 800;
    const tag = u.searchParams.get('tag') ?? undefined;
    return { itemId, tag: tag && /^[A-Za-z0-9]{1,64}$/.test(tag) ? tag : undefined, size };
  } catch {
    return null;
  }
}
