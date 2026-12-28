import { createHash } from 'node:crypto';
import { lstat, open, readdir, rmdir, unlink } from 'node:fs/promises';
import { join, posix } from 'node:path';
import NodeID3 from 'node-id3';
import type { CardManifest } from '@shared/schemas/manifest';
import { assertInside } from '../devices/confine';
import { PROTECTED } from '../sync/cardScan';

/**
 * "Other stuff on my card" (PLAN Q12/Q13, §3.6): everything on the card that Tune Loader didn't
 * write, grouped by folder, and the explicit, checked removal of picked groups.
 */

export interface ScannedFile {
  /** Card-relative POSIX path, NFC (what we show and compare). */
  rel: string;
  /** The same path with the names the filesystem really returned (macOS FAT gives NFD). */
  real: string;
  size: number;
  mtimeMs: number;
}

export interface OtherItem {
  /** Stable id: hash of the group path. */
  id: string;
  kind: 'folder' | 'file';
  /** Group path: the folder, or the file for loose files at the card root. */
  path: string;
  name: string;
  album?: string;
  artist?: string;
  songs: number;
  files: number;
  bytes: number;
}

export interface OtherScan {
  items: OtherItem[];
  files: ScannedFile[];
}

const AUDIO = /\.(mp3|m4a|m4b|aac|flac|ogg|opus|wav|wma)$/i;
const hidden = (name: string) => name.startsWith('.');
const groupId = (path: string) => createHash('sha1').update(path).digest('hex').slice(0, 16);

/** Read album/artist from the first ID3v2 tag in a file's head (no full-file read). */
async function readTags(abs: string): Promise<{ album?: string; artist?: string }> {
  const fh = await open(abs, 'r').catch(() => null);
  if (!fh) return {};
  try {
    const buf = Buffer.alloc(256 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const tags = NodeID3.read(buf.subarray(0, bytesRead), { noRaw: true });
    const album = tags.album?.trim() || undefined;
    const artist = (tags.performerInfo || tags.artist)?.trim() || undefined;
    return { album, artist };
  } catch {
    return {};
  } finally {
    await fh.close();
  }
}

/** Every regular, non-hidden file outside protected folders, with real names, size and mtime. */
async function walkCard(mount: string, maxDepth = 10): Promise<ScannedFile[]> {
  const out: ScannedFile[] = [];
  const walk = async (dir: string, rel: string, real: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (depth === 0) throw err;
      return;
    }
    for (const e of entries) {
      if (hidden(e.name)) continue; // .Trashes, ._ files, .offline-syncer, .metadata_never_index…
      if (depth === 0 && PROTECTED.has(e.name.toLowerCase())) continue;
      const name = e.name.normalize('NFC');
      const childRel = rel ? `${rel}/${name}` : name;
      const childReal = real ? `${real}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(dir, e.name), childRel, childReal, depth + 1);
      else if (e.isFile()) {
        const st = await lstat(join(dir, e.name)).catch(() => null);
        if (st?.isFile())
          out.push({ rel: childRel, real: childReal, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  await walk(mount, '', '', 0);
  return out;
}

/** Scan the card for things Tune Loader didn't put there, grouped by folder. */
export async function scanOtherStuff(mount: string, manifest: CardManifest): Promise<OtherScan> {
  const ours = new Set([
    ...manifest.files.map((f) => f.path),
    ...manifest.playlists.map((p) => p.path),
    ...(manifest.artwork ?? []).map((a) => a.path),
  ]);
  const files = (await walkCard(mount)).filter((f) => !ours.has(f.rel));
  const groups = new Map<string, ScannedFile[]>();
  for (const f of files) {
    const dir = posix.dirname(f.rel);
    const key = dir === '.' ? f.rel : dir;
    const list = groups.get(key);
    if (list) list.push(f);
    else groups.set(key, [f]);
  }
  const items: OtherItem[] = [];
  for (const [path, list] of groups) {
    const kind = list.length === 1 && list[0]!.rel === path ? 'file' : 'folder';
    const audio = list.filter((f) => AUDIO.test(f.rel));
    const tags = audio[0] ? await readTags(join(mount, audio[0].real)) : {};
    items.push({
      id: groupId(path),
      kind,
      path,
      name: posix.basename(path),
      ...tags,
      songs: audio.length,
      files: list.length,
      bytes: list.reduce((n, f) => n + f.size, 0),
    });
  }
  items.sort((a, b) => a.path.localeCompare(b.path));
  return { items, files };
}

export interface RemoveResult {
  removed: string[];
  refused: { path: string; reason: string }[];
}

/**
 * Remove picked "other stuff" groups (PLAN §3.6 rules a–e): only files from `scan` (a) in a
 * picked group (b), inside the card (c), not protected or hidden (d), and unchanged since the
 * scan (e). File by file, never following symlinks; then empty folders bottom-up. No rm -rf.
 */
export async function removeOtherStuff(
  mount: string,
  scan: OtherScan,
  pickedIds: string[],
  log?: (message: string) => void,
  /** Each file as it goes, for a card that is pulled out half way. */
  onRemoved?: () => void,
): Promise<RemoveResult> {
  const picked = new Set(pickedIds);
  const result: RemoveResult = { removed: [], refused: [] };
  const groups = new Map(scan.items.map((i) => [i.path, i]));
  const dirs = new Set<string>();
  for (const f of scan.files) {
    const dir = posix.dirname(f.rel);
    const group = groups.get(dir === '.' ? f.rel : dir);
    if (!group || !picked.has(group.id)) continue;
    const refuse = (reason: string) => {
      result.refused.push({ path: f.rel, reason });
      log?.(`other stuff: refused ${f.rel}: ${reason}`);
    };
    const parts = f.real.split('/');
    if (parts.some(hidden) || PROTECTED.has(parts[0]!.toLowerCase())) {
      refuse('protected');
      continue;
    }
    const abs = join(mount, ...parts);
    try {
      await assertInside([mount], abs);
    } catch {
      refuse('outside the card');
      continue;
    }
    const st = await lstat(abs).catch(() => null);
    if (!st) continue; // already gone
    if (!st.isFile()) {
      refuse('not a plain file');
      continue;
    }
    if (st.size !== f.size || st.mtimeMs !== f.mtimeMs) {
      refuse('changed since the scan');
      continue;
    }
    await unlink(abs);
    onRemoved?.();
    await unlink(join(mount, ...parts.slice(0, -1), `._${parts[parts.length - 1]}`)).catch(
      () => undefined,
    );
    result.removed.push(f.rel);
    log?.(`other stuff: removed ${f.rel}`);
    for (let i = parts.length - 1; i > 0; i--) dirs.add(parts.slice(0, i).join('/'));
  }
  // Deepest first; rmdir only succeeds on empty folders (after macOS junk is cleared).
  for (const d of [...dirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
    const abs = join(mount, ...d.split('/'));
    const entries = await readdir(abs).catch(() => null);
    if (!entries) continue;
    if (!entries.every((e) => e === '.DS_Store' || e.startsWith('._'))) continue;
    for (const j of entries) await unlink(join(abs, j)).catch(() => undefined);
    await rmdir(abs).catch(() => undefined);
  }
  return result;
}
