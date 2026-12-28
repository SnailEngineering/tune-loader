import type { Dirent } from 'node:fs';
import { access, mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { NetError } from '../net/errors';
import { atomicWriteJson, readJsonWithFallback } from '../storage/atomicJson';
import {
  AUDIO_TYPES,
  extension,
  fromPath,
  noTags,
  readEmbeddedCover,
  readFileTags,
  type FileTags,
} from './tags';

/**
 * The index of one music folder (docs/SOURCES.md): what is in it, and each song's tags, kept on
 * disk so a rescan only reads new and changed files. Strictly read-only towards the folder.
 * An unplugged drive must never look like an empty library: anything doubtful is "unreachable".
 */

export interface IndexedFile {
  size: number;
  mtimeMs: number;
  tags: FileTags;
  /** Has embedded art. Only checked where it matters: albums without a cover file. */
  picture?: boolean;
}

interface IndexData {
  /** Path inside the folder (POSIX separators, names exactly as on disk) → song. */
  files: Record<string, IndexedFile>;
  /** Folder → its cover file and date. */
  covers: Record<string, { name: string; mtimeMs: number }>;
  artistImages: Record<string, { name: string; mtimeMs: number }>;
  playlists: string[];
}

const IndexFile = z.object({
  schema: z.literal(1),
  files: z.record(z.string(), z.any()),
  covers: z.record(z.string(), z.any()),
  artistImages: z.record(z.string(), z.any()),
  playlists: z.array(z.string()),
});

const COVER = /^(cover|folder|front|album|albumart)\.(jpe?g|png)$/i;
const ARTIST = /^artist\.(jpe?g|png)$/i;
const PARALLEL = 4;
const SAVE_EVERY = 500;
const MAX_DEPTH = 12;
const FRESH_MS = 5000;
const OPEN_TIMEOUT_MS = 10_000;

const nfc = (s: string) => s.normalize('NFC');
const codeOf = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/** Is `rel` inside one of the chosen top folders? No choice means everything. */
export const inFolders = (rel: string, folders: string[]) =>
  !folders.length || folders.some((f) => nfc(rel).startsWith(`${nfc(f)}/`));

/** Network drives can hang for minutes; give up on simple questions sooner. */
async function soon<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new NetError('timeout', 'The music folder took too long to answer')),
      OPEN_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function eachParallel<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
}

/** Check a folder a grown-up typed or picked, and return the path to store. */
export async function checkFolder(input: string, home: string): Promise<string> {
  const typed = input.trim();
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(typed))
    throw new NetError('network-address', 'Connect the network drive first, then pick its folder');
  const path = typed.replace(/^~(?=$|[/\\])/, home);
  if (!/^(\/|\\\\|[a-z]:[\\/])/i.test(path))
    throw new NetError('invalid-input', 'That is not a full folder path');
  let names: string[];
  try {
    names = await soon(readdir(path));
  } catch (err) {
    if (err instanceof NetError) throw err;
    if (codeOf(err) === 'EACCES' || codeOf(err) === 'EPERM')
      throw new NetError('forbidden', 'This computer may not open that folder');
    throw new NetError('folder-missing', `Can't open that folder (${codeOf(err)})`);
  }
  if (names.includes('.offline-syncer'))
    throw new NetError('folder-is-card', 'That is a music card, not a music library');
  return path.length > 1 && !/^[a-z]:[\\/]$/i.test(path) ? path.replace(/[\\/]+$/, '') : path;
}

export class FolderIndex {
  private data: IndexData | null = null;
  private loading: Promise<void> | null = null;
  private scanning = new Map<string, Promise<void>>();
  private scannedAt = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  /** The folder's own list, while it is being asked for. */
  private listing: Promise<Dirent[]> | null = null;
  /** Goes up whenever the contents change, so views know when to rebuild. */
  version = 0;

  constructor(
    readonly root: string,
    private readonly file: string,
    private readonly log: (level: 'info' | 'warn', message: string) => void = () => undefined,
  ) {}

  abs(rel: string): string {
    return join(this.root, rel);
  }

  get contents(): IndexData {
    return this.data ?? { files: {}, covers: {}, artistImages: {}, playlists: [] };
  }

  private load(): Promise<void> {
    return (this.loading ??= readJsonWithFallback(this.file, (raw) => IndexFile.parse(raw)).then(
      (read) => {
        if (read) this.data = read.value as unknown as IndexData;
        this.version++;
      },
    ));
  }

  /** Top-level folders, for "which folders can this kid see?". */
  async topFolders(): Promise<string[]> {
    const entries = await this.top();
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  }

  /** Throws "unreachable" when the drive is gone, or an empty mount point is left behind. */
  async assertOnline(): Promise<void> {
    await this.load();
    const names = await this.top();
    if (!names.length && Object.keys(this.contents.files).length) throw this.gone('empty');
  }

  private gone(why: unknown): NetError {
    return new NetError('unreachable', `Music folder is not available (${String(why)})`);
  }

  /**
   * What is in the folder itself. A dead network drive may never answer, and only a few such
   * questions fit in Node's thread pool: ask one at a time, however often someone wants to know.
   */
  private async top(): Promise<Dirent[]> {
    this.listing ??= readdir(this.root, { withFileTypes: true }).finally(() => {
      this.listing = null;
    });
    try {
      return await soon(this.listing);
    } catch (err) {
      if (err instanceof NetError) throw err;
      throw this.gone(codeOf(err) ?? err);
    }
  }

  /** The index, scanning only if nothing is known about these folders yet. */
  async ready(folders: string[]): Promise<void> {
    await this.load();
    if (Object.keys(this.contents.files).some((rel) => inFolders(rel, folders)))
      return this.assertOnline();
    await this.scan(folders);
  }

  /** Bring the index up to date. Calls for the same folders share one scan. */
  scan(folders: string[]): Promise<void> {
    const key = JSON.stringify([...folders].sort());
    const running = this.scanning.get(key);
    if (running) return running;
    if (Date.now() - (this.scannedAt.get(key) ?? 0) < FRESH_MS) return this.assertOnline();
    const run = this.queue.then(() => this.doScan(folders));
    this.queue = run.catch(() => undefined);
    const tracked = run
      .then(() => void this.scannedAt.set(key, Date.now()))
      .finally(() => this.scanning.delete(key));
    this.scanning.set(key, tracked);
    return tracked;
  }

  private async doScan(folders: string[]): Promise<void> {
    await this.assertOnline();
    const old = this.contents;
    const found: { rel: string; size: number; mtimeMs: number }[] = [];
    const next: IndexData = { files: {}, covers: {}, artistImages: {}, playlists: [] };

    const walk = async (rel: string, depth: number): Promise<void> => {
      let entries;
      try {
        entries = await readdir(this.abs(rel), { withFileTypes: true });
      } catch (err) {
        const code = codeOf(err);
        // A folder that vanished or is private is skipped; a failing drive stops the scan.
        if (code !== 'ENOENT' && code !== 'EACCES' && code !== 'EPERM') throw this.gone(code);
        this.log('warn', `folder scan: skipped a folder (${code})`);
        return;
      }
      const files = entries.filter((e) => e.isFile() && !e.name.startsWith('.'));
      await eachParallel(files, async (e) => {
        const path = rel ? `${rel}/${e.name}` : e.name;
        const ext = extension(e.name);
        const cover = COVER.test(e.name);
        const artist = ARTIST.test(e.name);
        if (ext === 'm3u' || ext === 'm3u8') next.playlists.push(path);
        if (!(ext in AUDIO_TYPES) && !cover && !artist) return;
        const st = await stat(this.abs(path)).catch((err: unknown) => {
          if (codeOf(err) === 'ENOENT') return null;
          throw this.gone(codeOf(err));
        });
        if (!st) return;
        if (cover) {
          // Two candidates: take the first by name, so the choice doesn't flip between scans.
          const have = next.covers[rel];
          if (!have || e.name < have.name) next.covers[rel] = { name: e.name, mtimeMs: st.mtimeMs };
        } else if (artist) next.artistImages[rel] = { name: e.name, mtimeMs: st.mtimeMs };
        else found.push({ rel: path, size: st.size, mtimeMs: st.mtimeMs });
      });
      if (depth >= MAX_DEPTH) return;
      for (const e of entries)
        if (e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$'))
          await walk(rel ? `${rel}/${e.name}` : e.name, depth + 1);
    };
    if (folders.length) for (const f of folders) await walk(f, 1);
    else await walk('', 0);

    const known = Object.keys(old.files).filter((rel) => inFolders(rel, folders));
    if (!found.length && known.length) throw this.gone('no songs left');

    // Keep what this scan didn't cover (other kids' folders).
    if (folders.length) {
      const outside = <T>(r: Record<string, T>) =>
        Object.fromEntries(Object.entries(r).filter(([k]) => !inFolders(`${k}/`, folders)));
      next.files = Object.fromEntries(
        Object.entries(old.files).filter(([k]) => !inFolders(k, folders)),
      );
      next.covers = { ...outside(old.covers), ...next.covers };
      next.artistImages = { ...outside(old.artistImages), ...next.artistImages };
      next.playlists.push(...old.playlists.filter((p) => !inFolders(p, folders)));
    }

    let read = 0;
    await eachParallel(found, async ({ rel, size, mtimeMs }) => {
      const before = old.files[rel];
      if (before && before.size === size && before.mtimeMs === mtimeMs) {
        next.files[rel] = before;
        return;
      }
      let tags: FileTags;
      try {
        tags = await readFileTags(this.abs(rel));
      } catch (err) {
        // Unreadable tags are normal; an unreadable file means the drive may be going away.
        await access(this.abs(rel)).catch((e: unknown) => {
          throw this.gone(codeOf(e));
        });
        this.log('warn', `folder scan: no tags in a .${extension(rel)} file: ${String(err)}`);
        tags = noTags(rel);
      }
      next.files[rel] = { size, mtimeMs, tags };
      // A long first scan survives the app being closed half-way.
      if (++read % SAVE_EVERY === 0)
        await this.save({ ...old, files: { ...old.files, ...next.files } });
    });
    await this.checkPictures(next);
    next.playlists.sort();
    // Mostly nothing is new: then nothing is rebuilt, and nothing written.
    if (!isDeepStrictEqual(next, old)) {
      this.data = next;
      this.version++;
      await this.save(next);
    }
    this.log('info', `folder scan: ${found.length} songs, ${read} read`);
  }

  /** For albums without a cover file, look for embedded art in their first song. */
  private async checkPictures(data: IndexData): Promise<void> {
    const first = new Map<string, string>();
    for (const rel of Object.keys(data.files).sort()) {
      const { albumDir } = fromPath(rel);
      if (data.covers[albumDir] || data.covers[posix.dirname(rel)]) continue;
      const key = `${albumDir}\0${data.files[rel]!.tags.album ?? ''}`;
      if (!first.has(key)) first.set(key, rel);
    }
    await eachParallel([...first.values()], async (rel) => {
      const f = data.files[rel]!;
      if (f.picture !== undefined) return;
      const art = await readEmbeddedCover(this.abs(rel)).catch(() => null);
      data.files[rel] = { ...f, picture: !!art };
    });
  }

  private async save(data: IndexData): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await atomicWriteJson(this.file, { schema: 1, ...data }, { backup: false });
  }
}
