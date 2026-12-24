import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  rmdir,
  stat,
  statfs,
  unlink,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Track } from '@shared/library';
import { selectionKey, type CardManifest, type ManifestFile } from '@shared/schemas/manifest';
import { CardSwappedError, type CardStore } from '../cards/cardStore';
import { assertInside, cardPath } from '../devices/confine';
import { NetError } from '../net/errors';
import { unlessAborted } from '../net/idle';
import { sourceOf, type ContentSource } from '../sources/contentSource';
import { scanCard } from './cardScan';
import { fits, plan, type DesiredSelection, type PlannedAdd } from './planner';
import { albumKey, BOOKS_ROOT } from './paths';
import { finishedPick, startedPick } from './picks';
import type { PlayerPreset } from './presets';
import { writePlaylists, type DesiredPlaylist } from './playlists';
import { fetchAlbumArt, stageAlbum, type FindCover } from './stage';

/**
 * The sync engine (PLAN §5.4–5.6). Plain module with injected dependencies so it can move into
 * a utilityProcess unchanged. Order: recover → expand selections → scan → plan → check space →
 * deletes → adds (album by album: stage locally, then copy to the card one file at a time in
 * track order, journaled in the manifest).
 */

export type SyncPhase = 'preparing' | 'removing' | 'downloading' | 'copying' | 'finishing';

export interface SyncProgress {
  phase: SyncPhase;
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
  current?: { title: string; album: string };
}

export type SyncResult =
  | {
      status: 'done' | 'card-full' | 'cancelled';
      added: number;
      removed: number;
      failed: { title: string; album: string; reason: string }[];
      manifest: CardManifest;
    }
  | {
      /** The server stopped answering part way: what did arrive is on the card. */
      status: 'server-lost';
      added: number;
      removed: number;
      failed: never[];
      error: NetError;
      manifest: CardManifest;
    }
  | { status: 'too-big'; shortBy: number; manifest: CardManifest };

export interface SyncDeps {
  source: ContentSource;
  /** The kid's audiobooks, when they have some as well as music. */
  books?: ContentSource;
  cards: CardStore;
  mount: string;
  stagingRoot: string;
  preset: PlayerPreset;
  bitrate: number;
  signal?: AbortSignal;
  /** Throws if the card must not be changed; asked before deleting and before each album. */
  guard?: () => Promise<void>;
  now?: () => Date;
  onProgress?: (p: SyncProgress) => void;
  log?: (level: 'info' | 'warn', message: string) => void;
  /** Covers for albums the source has none for. */
  findCover?: FindCover;
  /** Dev/test only: pause inside each card write, after the file is created. */
  copyDelayMs?: number;
  /** For tests: retry backoff. */
  retryDelay?: (attempt: number) => Promise<void>;
}

/** The card went away or failed under us (PLAN §5.6): pause and wait for it to come back. */
export class CardLostError extends Error {
  constructor(cause: unknown) {
    super(`card lost: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'CardLostError';
  }
}

const CARD_LOST_CODES = new Set(['EIO', 'EROFS', 'ENODEV', 'EBUSY', 'ENXIO']);
const codeOf = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

function cardError(err: unknown, mount: string): unknown {
  if (err instanceof CardSwappedError) return new CardLostError(err);
  const code = codeOf(err);
  if ((code && CARD_LOST_CODES.has(code)) || (code === 'ENOENT' && !existsSync(mount)))
    return new CardLostError(err);
  return err;
}

/** The card's audiobook folder, spelled as it is there (FAT ignores case, our lists don't). */
async function booksRootOn(mount: string): Promise<string> {
  const entries = await readdir(mount, { withFileTypes: true }).catch(() => []);
  const found = entries.find((e) => e.isDirectory() && /^audiobooks$/i.test(e.name));
  return found?.name ?? BOOKS_ROOT;
}

/** Undo a write that the journal says was interrupted (PLAN §5.4). */
export async function recover(
  manifest: CardManifest,
  deps: Pick<SyncDeps, 'cards' | 'mount' | 'log'>,
): Promise<CardManifest> {
  if (!manifest.inProgress) return manifest;
  const ours = new Set(manifest.files.map((f) => f.path));
  const roots = [manifest.layout.musicRoot, 'Playlists', await booksRootOn(deps.mount)].map((r) =>
    join(deps.mount, r),
  );
  const { pending, created } = manifest.inProgress;
  const partial = pending[0];
  if (partial && !ours.has(partial)) {
    try {
      const abs = cardPath(deps.mount, partial);
      await assertInside(roots, abs);
      // Unless the journal says we made the file, only an empty one is surely no loss. Older
      // versions didn't say, so what they half wrote stays.
      if (created || (await lstat(abs)).size === 0) {
        await unlink(abs);
        deps.log?.('info', `recovered: removed partial ${partial}`);
      } else deps.log?.('warn', `recover: left ${partial} alone, it may not be ours`);
    } catch (err) {
      if (codeOf(err) !== 'ENOENT')
        deps.log?.('warn', `recover: could not remove ${partial}: ${String(err)}`);
    }
  }
  return deps.cards.save(deps.mount, { ...manifest, inProgress: null });
}

interface Expanded {
  desired: DesiredSelection[];
  playlists: DesiredPlaylist[];
  pinned: Set<string>;
  unavailable: Set<string>;
}

async function expand(
  manifest: CardManifest,
  sources: (ContentSource | undefined)[],
  signal?: AbortSignal,
): Promise<Expanded> {
  const desired: DesiredSelection[] = [];
  const playlists: DesiredPlaylist[] = [];
  const pinned = new Set<string>();
  const unavailable = new Set<string>();
  for (const sel of manifest.selections) {
    if (sel.remove) continue; // taken off the card: its files get deleted
    const key = selectionKey(sel);
    const source = sourceOf(sources, sel);
    if (!source) {
      pinned.add(key); // another server or source: leave its files alone
      continue;
    }
    try {
      let tracks: Track[];
      if (sel.type === 'MusicAlbum')
        tracks = await unlessAborted(source.albumTracks(sel.id), signal);
      else if (sel.type === 'Playlist')
        tracks = (await unlessAborted(source.playlistEntries(sel.id), signal)).map((e) => e.track);
      else {
        const found = await unlessAborted(source.search(sel.name), signal);
        const t = found.tracks.find((x) => x.id === sel.id);
        if (!t) throw new NetError('not-found', 'track not found');
        tracks = [t];
      }
      if (sel.type === 'MusicAlbum' && tracks.length === 0)
        throw new NetError('not-found', 'album is empty');
      desired.push({ key, tracks });
      if (sel.type === 'Playlist')
        playlists.push({
          source: sel.source,
          id: sel.id,
          serverId: sel.serverId,
          name: sel.name,
          tracks,
        });
    } catch (err) {
      if (err instanceof NetError && (err.code === 'not-found' || err.code === 'forbidden')) {
        pinned.add(key);
        unavailable.add(key);
        continue;
      }
      throw err; // offline or server trouble: don't sync on a partial picture
    }
  }
  return { desired, playlists, pinned, unavailable };
}

async function removeIfEmpty(dir: string, stopAt: string): Promise<void> {
  let cur = dir;
  while (cur.startsWith(`${stopAt}/`) || cur.startsWith(`${stopAt}\\`)) {
    const entries = await readdir(cur).catch(() => null);
    if (!entries) return;
    // AppleDouble and .DS_Store leftovers don't count as content.
    const junk = entries.filter((e) => e === '.DS_Store' || e.startsWith('._'));
    if (entries.length !== junk.length) return;
    for (const j of junk) await unlink(join(cur, j)).catch(() => undefined);
    await rmdir(cur).catch(() => undefined);
    cur = dirname(cur);
  }
}

const appleDouble = (abs: string) => join(dirname(abs), `._${abs.slice(dirname(abs).length + 1)}`);

/**
 * macOS writes AppleDouble `._name` companions on FAT, even for folders we create; cheap players
 * list them as broken songs (PLAN §5.6). Remove those that sit next to things we own.
 */
export async function cleanAppleDouble(mount: string, manifest: CardManifest): Promise<number> {
  const ours = new Set<string>([
    'Music',
    'Playlists',
    '.offline-syncer',
    '.metadata_never_index',
    manifest.layout.musicRoot,
  ]);
  for (const p of [
    ...manifest.files.map((f) => f.path),
    ...manifest.playlists.map((p) => p.path),
    ...(manifest.artwork ?? []).map((a) => a.path),
  ]) {
    const parts = p.split('/');
    for (let i = 1; i <= parts.length; i++) ours.add(parts.slice(0, i).join('/'));
  }
  let removed = 0;
  for (const rel of (await scanCard(mount)).keys()) {
    const slash = rel.lastIndexOf('/');
    const name = rel.slice(slash + 1);
    if (!name.startsWith('._')) continue;
    const target = `${slash >= 0 ? rel.slice(0, slash + 1) : ''}${name.slice(2)}`;
    if (!ours.has(target)) continue;
    await unlink(cardPath(mount, rel)).then(
      () => removed++,
      () => undefined,
    );
  }
  return removed;
}

/** Something that isn't ours is where a song should go. */
class InTheWayError extends Error {
  constructor() {
    super('a file is in the way');
    this.name = 'InTheWayError';
  }
}

const inTheWay = (err: unknown): never => {
  throw ['EEXIST', 'ENOTDIR'].includes(codeOf(err) ?? '') ? new InTheWayError() : err;
};

/** Whether anything is at `abs`; a file where one of its folders should be counts. */
const exists = (abs: string) =>
  lstat(abs).then(
    () => true,
    (err) => {
      if (codeOf(err) === 'ENOENT') return false;
      if (codeOf(err) === 'ENOTDIR') return true;
      throw err;
    },
  );

/**
 * One stream per file, straight to the final name, then fsync (PLAN §5.5). Only `overwrite`
 * writes over a file; `created` runs once the file is there, before anything goes in it.
 */
async function copyToCard(
  staged: string,
  dest: string,
  opts: { overwrite: boolean; created: () => Promise<void>; delayMs?: number },
): Promise<number> {
  await mkdir(dirname(dest), { recursive: true }).catch(inTheWay);
  const data = await readFile(staged);
  const fh = await open(dest, opts.overwrite ? 'w' : 'wx').catch(inTheWay);
  try {
    await opts.created();
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  const size = (await stat(dest)).size;
  if (size !== data.length)
    throw new Error(`size check failed for ${dest}: ${size} != ${data.length}`);
  await unlink(appleDouble(dest)).catch(() => undefined);
  return size;
}

const FOLDER_ART = 'folder.jpg';

/** `Music` or the audiobook folder: emptied folders are removed up to here, never this one. */
const topFolder = (mount: string, rel: string) => join(mount, rel.split('/')[0]!);

/**
 * Put the cover in each album folder as `folder.jpg` when the preset wants it, for players that
 * show it when browsing folders or can't read embedded art. Removes ours where the album is
 * gone; never replaces a picture someone else put there.
 */
export async function writeFolderArt(
  manifest: CardManifest,
  deps: Pick<SyncDeps, 'source' | 'books' | 'cards' | 'mount' | 'preset' | 'signal' | 'findCover'>,
): Promise<CardManifest> {
  const { mount, preset, signal } = deps;
  const roots = [manifest.layout.musicRoot, await booksRootOn(mount)].map((r) => join(mount, r));
  const albums = new Map<string, ManifestFile>();
  if (preset.folderJpg && preset.artPx)
    for (const f of manifest.files) {
      const dir = f.path.slice(0, f.path.lastIndexOf('/'));
      if (!albums.has(dir)) albums.set(dir, f);
    }
  const sizeOf = async (rel: string) =>
    (await stat(cardPath(mount, rel)).catch(() => null))?.size ?? null;

  let current = manifest;
  const save = async (artwork: { path: string; size: number }[]) => {
    current = await deps.cards.save(mount, { ...current, artwork });
  };
  for (const art of manifest.artwork ?? []) {
    const onCard = await sizeOf(art.path);
    const dir = dirname(art.path);
    if (albums.has(dir) && onCard === art.size) continue;
    if (!albums.has(dir) && onCard === art.size) {
      const abs = cardPath(mount, art.path);
      await assertInside(roots, abs);
      await unlink(abs);
      await unlink(appleDouble(abs)).catch(() => undefined);
      await removeIfEmpty(dirname(abs), topFolder(mount, art.path));
    }
    await save((current.artwork ?? []).filter((a) => a.path !== art.path));
  }

  const have = new Set((current.artwork ?? []).map((a) => a.path));
  for (const [dir, f] of albums) {
    signal?.throwIfAborted();
    const path = `${dir}/${FOLDER_ART}`;
    const source = sourceOf([deps.source, deps.books], f);
    if (have.has(path) || !f.albumId || !source) continue;
    if ((await sizeOf(path)) !== null) continue; // not ours: leave it
    const jpeg = await fetchAlbumArt(source, f.albumId, preset.artPx, signal, async () =>
      deps.findCover ? deps.findCover(f.musicBrainz, preset.artPx, 80, signal) : null,
    );
    if (!jpeg) continue;
    const abs = cardPath(mount, path);
    await assertInside(roots, abs);
    try {
      const fh = await open(abs, 'wx');
      try {
        await fh.writeFile(jpeg);
        await fh.sync();
      } finally {
        await fh.close();
      }
    } catch (err) {
      if (codeOf(err) === 'EEXIST') continue;
      await unlink(abs).catch(() => undefined);
      throw err;
    }
    await save([...(current.artwork ?? []), { path, size: jpeg.length }]);
  }
  return current;
}

export async function runSync(start: CardManifest, deps: SyncDeps): Promise<SyncResult> {
  const now = () => (deps.now ?? (() => new Date()))().toISOString();
  const { mount, cards, preset, signal } = deps;
  const booksRoot = await booksRootOn(mount);
  const roots = [start.layout.musicRoot, 'Playlists', booksRoot].map((r) => join(mount, r));
  const sources = [deps.source, deps.books];
  const progress: SyncProgress = {
    phase: 'preparing',
    filesDone: 0,
    filesTotal: 0,
    bytesDone: 0,
    bytesTotal: 0,
  };
  const emit = (p: Partial<SyncProgress> = {}) => deps.onProgress?.(Object.assign(progress, p));
  const failed: { title: string; album: string; reason: string }[] = [];
  let added = 0;
  let removed = 0;

  try {
    emit();
    await deps.guard?.();
    let manifest = await recover(start, deps);
    const { desired, playlists, pinned, unavailable } = await expand(manifest, sources, signal);
    const stamp = now();
    manifest = {
      ...manifest,
      selections: manifest.selections.map((s) => {
        const gone = unavailable.has(selectionKey(s));
        return gone
          ? { ...s, unavailableSince: s.unavailableSince ?? stamp }
          : { ...s, unavailableSince: undefined };
      }),
    };

    const card = await scanCard(mount);
    const fsInfo = await statfs(mount);
    const planned = plan({
      desired,
      manifestFiles: manifest.files,
      card,
      preset,
      asciiOnly: manifest.layout.asciiOnly,
      musicRoot: manifest.layout.musicRoot,
      booksRoot,
      bitrate: deps.bitrate,
      maxTranscode: deps.source.maxTranscodeBitrate,
      cluster: Number(fsInfo.bsize) || 32768,
      pinned,
    });
    // What each pick should end up with, and what it has so far.
    const wanted = new Map(desired.map((d) => [d.key, d.tracks.map((t) => t.id)]));
    const bytes = new Map(planned.adds.map((a) => [a.track.id, a.estimatedBytes]));
    const have = new Set(planned.keeps.map((k) => k.itemId));
    manifest = {
      ...manifest,
      selections: manifest.selections.map((s) => {
        const ids = wanted.get(selectionKey(s));
        return ids ? startedPick(s, ids, have, bytes) : s;
      }),
    };
    const room = fits(planned, {
      freeBytes: Number(fsInfo.bavail) * Number(fsInfo.bsize),
      sizeBytes: Number(fsInfo.blocks) * Number(fsInfo.bsize),
    });
    if (!room.fits) {
      manifest = await cards.save(mount, manifest);
      return { status: 'too-big', shortBy: room.shortBy, manifest };
    }

    // ---- Deletes first, to free space ----
    await deps.guard?.();
    emit({
      phase: 'removing',
      filesTotal: planned.deletes.length + planned.adds.length,
      bytesTotal: planned.bytesToAdd,
    });
    for (const f of planned.deletes) {
      signal?.throwIfAborted();
      const abs = cardPath(mount, f.path);
      await assertInside(roots, abs);
      const st = await stat(abs).catch(() => null);
      if (st && st.size === f.size) {
        await unlink(abs);
        await unlink(appleDouble(abs)).catch(() => undefined);
        await removeIfEmpty(dirname(abs), topFolder(mount, f.path));
        removed++;
      }
      emit({ filesDone: ++progress.filesDone });
    }
    const keepByItem = new Map(planned.keeps.map((k) => [k.itemId, k]));
    manifest = await cards.save(mount, {
      ...manifest,
      files: manifest.files.flatMap((f) => {
        const k = keepByItem.get(f.itemId);
        return k && k.path === f.path
          ? [k]
          : planned.adds.some((a) => a.readd && a.path === f.path)
            ? [f]
            : [];
      }),
    });

    // ---- Adds, album by album ----
    const albums: PlannedAdd[][] = [];
    for (const a of planned.adds) {
      const last = albums[albums.length - 1];
      if (last && albumKey(last[0]!.track) === albumKey(a.track)) last.push(a);
      else albums.push([a]);
    }
    const jobId = randomUUID();
    let cardFull = false;
    let lost: NetError | undefined;
    for (const [n, album] of albums.entries()) {
      if (cardFull || lost) break;
      signal?.throwIfAborted();
      await deps.guard?.();
      const stagingDir = join(deps.stagingRoot, jobId, String(n));
      emit({
        phase: 'downloading',
        current: { title: album[0]!.track.name, album: album[0]!.track.album },
      });
      const { staged, ...stagedAlbum } = await stageAlbum(
        sourceOf(sources, album[0]!.track)!,
        album,
        { dir: stagingDir, preset, signal, delay: deps.retryDelay, findCover: deps.findCover },
      );
      lost = stagedAlbum.lost;
      try {
        for (let i = 0; i < staged.length; i++) {
          signal?.throwIfAborted();
          const s = staged[i]!;
          const { track } = s.add;
          if (!s.file) {
            failed.push({
              title: track.name,
              album: track.album,
              reason: s.error ?? 'download failed',
            });
            emit({ filesDone: ++progress.filesDone });
            continue;
          }
          emit({ phase: 'copying', current: { title: track.name, album: track.album } });
          const dest = cardPath(mount, s.add.path);
          await assertInside(roots, dest);
          const inTheWayOfIt = () => {
            failed.push({ title: track.name, album: track.album, reason: 'a file is in the way' });
            emit({ filesDone: ++progress.filesDone });
          };
          if (!s.add.readd && (await exists(dest))) {
            inTheWayOfIt();
            continue;
          }
          const pending = staged
            .slice(i)
            .filter((x) => x.file)
            .map((x) => x.add.path);
          const journal = async (created: boolean) => {
            manifest = await cards.save(mount, {
              ...manifest,
              inProgress: { jobId, startedAt: stamp, pending, created },
            });
          };
          // The last song's save usually says this already; still make sure of the card.
          if (manifest.inProgress?.pending[0] === s.add.path)
            await cards.refuseOtherList(mount, manifest.cardId);
          else await journal(false);
          let size: number;
          try {
            size = await copyToCard(s.file, dest, {
              overwrite: s.add.readd,
              created: () => journal(true),
              delayMs: deps.copyDelayMs,
            });
          } catch (err) {
            if (err instanceof InTheWayError) {
              // Forget the journal entry, or recovery could take it for our half-written song.
              manifest = await cards.save(mount, { ...manifest, inProgress: null });
              inTheWayOfIt();
              continue;
            }
            if (codeOf(err) === 'ENOSPC') {
              await unlink(dest).catch(() => undefined);
              manifest = await cards.save(mount, { ...manifest, inProgress: null });
              cardFull = true;
              break;
            }
            throw err;
          }
          const entry: ManifestFile = {
            path: s.add.path,
            source: track.source,
            serverId: track.serverId,
            itemId: track.id,
            albumId: track.albumId || undefined,
            musicBrainz: track.musicBrainz,
            ownedBy: s.add.ownedBy,
            size,
            origin: { container: track.file.container },
            output: {
              codec: s.add.output.codec,
              bitrate: s.add.output.bitrate,
              transcoded: s.add.output.transcode,
            },
            writtenAt: now(),
          };
          manifest = await cards.save(mount, {
            ...manifest,
            // What its picks still need, in case the load ends before it can work that out.
            selections: manifest.selections.map((x) =>
              x.estimatedBytes && s.add.ownedBy.includes(selectionKey(x))
                ? { ...x, estimatedBytes: Math.max(0, x.estimatedBytes - s.add.estimatedBytes) }
                : x,
            ),
            files: [...manifest.files.filter((f) => f.path !== entry.path), entry],
            inProgress:
              pending.length > 1
                ? { jobId, startedAt: stamp, pending: pending.slice(1), created: false }
                : null,
          });
          added++;
          have.add(track.id);
          emit({
            filesDone: ++progress.filesDone,
            bytesDone: progress.bytesDone + s.add.estimatedBytes,
          });
        }
      } finally {
        await rm(stagingDir, { recursive: true, force: true });
      }
    }

    emit({ phase: 'finishing', current: undefined });
    await deps.guard?.();
    let playlistFiles = manifest.playlists;
    let playlistsWritten = false;
    try {
      playlistFiles = await writePlaylists(manifest, playlists, mount, preset, pinned);
      playlistsWritten = true;
    } catch (err) {
      if (codeOf(err) !== 'ENOSPC') throw err;
      cardFull = true;
    }
    // Fetching covers from a server that has gone would only be waiting.
    if (!cardFull && !lost) {
      try {
        manifest = await writeFolderArt(manifest, deps);
      } catch (err) {
        if (codeOf(err) !== 'ENOSPC') throw err;
        cardFull = true;
      }
    }
    await cleanAppleDouble(mount, { ...manifest, playlists: playlistFiles }).catch((err) =>
      deps.log?.('warn', `AppleDouble cleanup failed: ${String(err)}`),
    );
    const stillOwned = new Set(manifest.files.flatMap((f) => f.ownedBy));
    manifest = await cards.save(mount, {
      ...manifest,
      // Taken-off selections are gone once none of their files remain.
      selections: manifest.selections
        .filter((s) => !s.remove || stillOwned.has(selectionKey(s)))
        .map((s) => {
          const ids = wanted.get(selectionKey(s));
          if (!ids) return s;
          const written = s.type !== 'Playlist' || playlistsWritten;
          return finishedPick(s, ids, have, bytes, { written, complete: !cardFull && !lost });
        }),
      playlists: playlistFiles,
      inProgress: null,
    });
    await rm(join(deps.stagingRoot, jobId), { recursive: true, force: true });
    if (lost && !cardFull)
      return { status: 'server-lost', added, removed, failed: [], error: lost, manifest };
    return { status: cardFull ? 'card-full' : 'done', added, removed, failed, manifest };
  } catch (err) {
    if (signal?.aborted) {
      // Undo the interrupted write now; the journal would also handle it on the next sync.
      const read = await cards.read(mount).catch(() => null);
      const m = read ? await recover(read.manifest, deps).catch(() => read.manifest) : start;
      return { status: 'cancelled', added, removed, failed, manifest: m };
    }
    throw cardError(err, mount);
  }
}
