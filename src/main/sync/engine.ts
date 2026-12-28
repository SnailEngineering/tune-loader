import { createHash, randomUUID } from 'node:crypto';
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
import type { FailedSong, LoadKind } from '@shared/ipc';
import type { Track } from '@shared/library';
import { selectionKey, type CardManifest, type ManifestFile } from '@shared/schemas/manifest';
import { CardListError, CardSwappedError, type CardStore } from '../cards/cardStore';
import { assertInside, cardPath, lookAt } from '../devices/confine';
import { NetError } from '../net/errors';
import { unlessAborted } from '../net/idle';
import { sourceOf, type ContentSource } from '../sources/contentSource';
import { scanCard } from './cardScan';
import { fits, plan, type DesiredSelection, type PlannedAdd } from './planner';
import { albumKey, BOOKS_ROOT } from './paths';
import { finishedPick, pickState, startedPick } from './picks';
import { pickTracks } from './pickTracks';
import type { PlayerPreset } from './presets';
import { PLAYLIST_DIR, writePlaylists, type DesiredPlaylist } from './playlists';
import { fetchAlbumArt, stageAlbum, type FindCover } from './stage';

/** A song that didn't make it. `reason` is for the log, `code` for the screen. */
export interface FailedTrack extends FailedSong {
  reason: string;
}

/**
 * The sync engine (PLAN §5.4–5.6). Plain module with injected dependencies so it can move into
 * a utilityProcess unchanged. Order: recover → take off → expand selections → scan → plan →
 * check space → deletes → adds (album by album: stage locally, then copy to the card one file at a time in
 * track order, journaled in the manifest).
 */

export type SyncPhase =
  'preparing' | 'removing' | 'downloading' | 'copying' | 'checking' | 'finishing';

export interface SyncProgress {
  phase: SyncPhase;
  filesDone: number;
  filesTotal: number;
  /**
   * How far the load is, 0 to 1. A song to add is two steps (fetched, then on the card) and a
   * third if it gets checked, one to remove is one. Unset until there is a plan.
   */
  fraction?: number;
  /** While fetching: how much of this album has arrived. */
  fetchedBytes?: number;
  bytesDone: number;
  bytesTotal: number;
  /** `book`: a chapter of an audiobook, not a song. */
  current?: { title: string; album: string; book?: boolean };
  /** What is being loaded, or taken off if nothing is. Unset until there is a plan. */
  what?: LoadKind;
}

export type SyncResult =
  | {
      /** `card-bad`: songs were not on the card as written (they are in `failed`). */
      status: 'done' | 'card-full' | 'cancelled' | 'card-bad';
      added: number;
      removed: number;
      failed: FailedTrack[];
      /** New songs could not be read back this time. */
      notChecked?: boolean;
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
  | { status: 'too-big'; shortBy: number; removed: number; manifest: CardManifest };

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
  /**
   * Make the computer forget what it wrote, so that reading a song back reads the card. False if
   * that didn't work this time; unset where it can't be done, as then a check proves nothing.
   */
  forget?: () => Promise<boolean>;
  /** Songs written but not checked yet, path → SHA-256. Outlives a load that is cut short. */
  unchecked?: Map<string, string>;
  /** Throws if the card must not be changed; asked before deleting and before each album. */
  guard?: () => Promise<void>;
  now?: () => Date;
  onProgress?: (p: SyncProgress) => void;
  log?: (level: 'info' | 'warn', message: string) => void;
  /** Songs taken off so far, for a load that ends in an error. */
  onRemoved?: (removed: number) => void;
  /** Songs put on the card so far, for a card that goes in a way that doesn't say so. */
  onAdded?: (added: number) => void;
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
    super(`card lost: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'CardLostError';
  }
}

const CARD_LOST_CODES = new Set(['EIO', 'EROFS', 'ENODEV', 'EBUSY', 'ENXIO']);
const codeOf = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/** `err` as a CardLostError if it says that the card has gone or is failing. */
export function cardError(err: unknown, mount: string): unknown {
  if (err instanceof CardSwappedError) return new CardLostError(err);
  if (err instanceof CardListError && err.state === 'unreadable') return new CardLostError(err);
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
  let { files } = manifest;
  // One of ours that was being written over is neither the old song nor the new one.
  if (partial && (created || !ours.has(partial))) {
    try {
      const abs = cardPath(deps.mount, partial);
      await assertInside(roots, abs);
      // Unless the journal says we made the file, only an empty one is surely no loss. Older
      // versions didn't say, so what they half wrote stays.
      if (created || (await lstat(abs)).size === 0) {
        await unlink(abs);
        files = files.filter((f) => f.path !== partial);
        deps.log?.('info', `recovered: removed partial ${partial}`);
      } else deps.log?.('warn', `recover: left ${partial} alone, it may not be ours`);
    } catch (err) {
      if (codeOf(err) !== 'ENOENT')
        deps.log?.('warn', `recover: could not remove ${partial}: ${String(err)}`);
    }
  }
  return deps.cards.save(deps.mount, { ...manifest, files, inProgress: null });
}

interface Expanded {
  desired: DesiredSelection[];
  playlists: DesiredPlaylist[];
  pinned: Set<string>;
  unavailable: Set<string>;
  /** Per playlist pick, songs hidden from this kid that are still at the source. */
  held: Map<string, Set<string>>;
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
  const held = new Map<string, Set<string>>();
  const albumOf = new Map(manifest.files.map((f) => [f.itemId, f.albumId]));
  const albums = new Map<string, Promise<Track[]>>();
  for (const sel of manifest.selections) {
    if (sel.remove) continue; // taken off the card: its files get deleted
    const key = selectionKey(sel);
    const source = sourceOf(sources, sel);
    if (!source) {
      pinned.add(key); // another server or source: leave its files alone
      continue;
    }
    try {
      const albumTracks = (id: string) => {
        const at = `${sel.source}:${sel.serverId}:${id}`;
        const asked = albums.get(at) ?? source.albumTracks(id);
        albums.set(at, asked);
        return asked;
      };
      const pick = { ...sel, albumId: sel.albumId ?? albumOf.get(sel.id) };
      const tracks = await unlessAborted(pickTracks(source, pick, albumTracks), signal);
      if (sel.type === 'Playlist') {
        const hidden = await unlessAborted(
          source.hiddenInPlaylist?.(sel.id) ?? Promise.resolve([]),
          signal,
        );
        if (hidden.length) held.set(key, new Set(hidden));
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
  return { desired, playlists, pinned, unavailable, held };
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
): Promise<{ size: number; hash: string }> {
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
  return { size, hash: sha256(data) };
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** Whether the card gives back what was written. A song that can't be read is as bad as lost. */
async function intact(abs: string, hash: string, stillThere: () => Promise<void>) {
  try {
    return sha256(await readFile(abs)) === hash;
  } catch {
    await stillThere();
    return false;
  }
}

const FOLDER_ART = 'folder.jpg';

/** `Music` or the audiobook folder: emptied folders are removed up to here, never this one. */
const topFolder = (mount: string, rel: string) => join(mount, rel.split('/')[0]!);

type FolderArtDeps = Pick<
  SyncDeps,
  'source' | 'books' | 'cards' | 'mount' | 'preset' | 'signal' | 'findCover'
>;

/** Where folder pictures may be, and the folders that want one: those with songs of ours. */
async function artFolders(manifest: CardManifest, { mount, preset }: FolderArtDeps) {
  const roots = [manifest.layout.musicRoot, await booksRootOn(mount)].map((r) => join(mount, r));
  const albums = new Map<string, ManifestFile>();
  if (preset.folderJpg && preset.artPx)
    for (const f of manifest.files) {
      const dir = f.path.slice(0, f.path.lastIndexOf('/'));
      if (!albums.has(dir)) albums.set(dir, f);
    }
  const sizeOf = async (rel: string) =>
    (await stat(cardPath(mount, rel)).catch(() => null))?.size ?? null;
  return { roots, albums, sizeOf };
}

/** Remove the folder pictures we wrote where the album is gone. */
export async function pruneFolderArt(
  manifest: CardManifest,
  deps: FolderArtDeps,
): Promise<CardManifest> {
  const { mount } = deps;
  const { roots, albums, sizeOf } = await artFolders(manifest, deps);
  let current = manifest;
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
    current = await deps.cards.save(mount, {
      ...current,
      artwork: (current.artwork ?? []).filter((a) => a.path !== art.path),
    });
  }
  return current;
}

/**
 * Put the cover in each album folder as `folder.jpg` when the preset wants it, for players that
 * show it when browsing folders or can't read embedded art. Never replaces a picture someone
 * else put there.
 */
export async function addFolderArt(
  manifest: CardManifest,
  deps: FolderArtDeps,
): Promise<CardManifest> {
  const { mount, preset, signal } = deps;
  const { roots, albums, sizeOf } = await artFolders(manifest, deps);
  let current = manifest;
  const save = async (artwork: { path: string; size: number }[]) => {
    current = await deps.cards.save(mount, { ...current, artwork });
  };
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

/**
 * Take off what the kid took off, from the card's own list alone, so that it works with the server
 * away. A song another pick has stays, and so does a file that isn't the size we wrote. `wanted`
 * is what waiting picks turned out to hold, when the server could say: those songs move to them.
 */
async function takeOff(
  manifest: CardManifest,
  deps: SyncDeps,
  roots: string[],
  onRemoved: () => void,
  wanted: DesiredSelection[],
): Promise<CardManifest> {
  const { mount } = deps;
  const off = new Set(manifest.selections.filter((s) => s.remove).map(selectionKey));
  if (!off.size) return manifest;
  const files: ManifestFile[] = [];
  for (const f of manifest.files) {
    let owners = f.ownedBy.filter((key) => !off.has(key));
    if (!owners.length && f.ownedBy.length)
      owners = wanted.filter((d) => d.tracks.some((t) => t.id === f.itemId)).map((d) => d.key);
    if (owners.length || !f.ownedBy.length) {
      files.push({ ...f, ownedBy: owners });
      continue;
    }
    deps.signal?.throwIfAborted();
    const abs = cardPath(mount, f.path);
    await assertInside(roots, abs);
    const st = await lookAt(mount, abs);
    if (st && st.size === f.size) {
      await unlink(abs);
      await unlink(appleDouble(abs)).catch(() => undefined);
      await removeIfEmpty(dirname(abs), topFolder(mount, f.path));
      onRemoved();
    }
  }
  const playlists: CardManifest['playlists'] = [];
  for (const p of manifest.playlists) {
    if (!off.has(selectionKey({ ...p, type: 'Playlist' }))) {
      playlists.push(p);
      continue;
    }
    const abs = cardPath(mount, p.path);
    await assertInside([join(mount, PLAYLIST_DIR)], abs);
    await unlink(abs).catch(() => undefined);
    await unlink(appleDouble(abs)).catch(() => undefined);
  }
  const left = await pruneFolderArt({ ...manifest, files, playlists }, deps);
  return deps.cards.save(mount, { ...left, selections: left.selections.filter((s) => !s.remove) });
}

const isBook = (x: { source: Track['source'] }) => x.source === 'audiobookshelf';

/** What to call a track on screen. */
const named = (t: Track) => ({ title: t.name, album: t.album, book: isBook(t) });

function kindOf(files: { source: Track['source'] }[]): LoadKind | undefined {
  if (!files.length) return undefined;
  if (files.every(isBook)) return 'books';
  return files.some(isBook) ? 'both' : 'music';
}

/** Whether every song on the card's list is there. */
async function allThere(mount: string, files: ManifestFile[]): Promise<boolean> {
  for (const f of files) {
    const st = await stat(cardPath(mount, f.path)).catch(() => null);
    if (st?.size !== f.size) return false;
  }
  return true;
}

const gainOnly = (manifest: CardManifest) =>
  manifest.selections.filter((s) => s.keepSongs).map(selectionKey);

/** Whether a load has something to fetch for the picks it can reach. */
function waiting(manifest: CardManifest, sources: (ContentSource | undefined)[]): boolean {
  const owned = new Set(manifest.files.flatMap((f) => f.ownedBy));
  return manifest.selections.some(
    (s) => sourceOf(sources, s) && pickState(s, owned.has(selectionKey(s)) ? 1 : 0) !== null,
  );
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
  let steps = 0;
  let allSteps = 0;
  const step = () => {
    progress.fraction = allSteps ? ++steps / allSteps : 1;
  };
  /** A song has been dealt with: on the card, or not going to be. */
  const songDone = (p: Partial<SyncProgress> = {}) => {
    step();
    emit({ ...p, filesDone: progress.filesDone + 1 });
  };
  const failed: FailedTrack[] = [];
  const unchecked = deps.unchecked ?? new Map<string, string>();
  const names = new Map<string, ReturnType<typeof named>>();
  let added = 0;
  let removed = 0;

  try {
    emit();
    await deps.guard?.();
    let manifest = await recover(start, deps);
    const tookOff = manifest.selections.some((s) => s.remove);
    const ask = () => expand(manifest, sources, signal);
    // A waiting pick may want a song that is being taken off: ask what it holds first, or the
    // song would only be fetched again.
    let expanded: Expanded | undefined;
    let noAnswer: NetError | undefined;
    const staying = { ...manifest, selections: manifest.selections.filter((s) => !s.remove) };
    if (tookOff && waiting(staying, sources)) {
      try {
        expanded = await ask();
      } catch (err) {
        if (signal?.aborted || !(err instanceof NetError)) throw err;
        noAnswer = err;
      }
    }
    if (tookOff) emit({ phase: 'removing' });
    const tookOne = () => {
      removed++;
      deps.onRemoved?.(removed);
    };
    manifest = await takeOff(manifest, deps, roots, tookOne, expanded?.desired ?? []);
    const done = async (status: 'done') => {
      await cleanAppleDouble(mount, manifest).catch((err) =>
        deps.log?.('warn', `AppleDouble cleanup failed: ${String(err)}`),
      );
      const notChecked = !!deps.forget && unchecked.size > 0;
      return { status, added, removed, failed, notChecked, manifest };
    };
    // Taking things off needs no server, unless something else is left to do.
    const settled =
      !waiting(manifest, sources) &&
      manifest.selections.every((s) => s.content) &&
      (await allThere(mount, manifest.files));
    if (tookOff && !expanded && settled) {
      emit({ fraction: 1 });
      return await done('done');
    }

    if (!expanded && !noAnswer) {
      try {
        expanded = await ask();
      } catch (err) {
        if (signal?.aborted || !(err instanceof NetError)) throw err;
        noAnswer = err;
      }
    }
    if (!expanded) {
      // The server can't say what the picks hold, so nothing about them changes.
      const error = noAnswer!;
      deps.log?.('warn', `server unavailable: ${error.code} ${error.message}`);
      if (!waiting(manifest, sources) && (await allThere(mount, manifest.files)))
        return await done('done');
      return { status: 'server-lost', added, removed, failed: [], error, manifest };
    }
    const { desired, playlists, pinned, unavailable, held } = expanded;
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
      // A pick that only gains holds on to whatever it has.
      pinned: new Set([...pinned, ...gainOnly(manifest)]),
      held,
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
      return { status: 'too-big', shortBy: room.shortBy, removed, manifest };
    }

    // ---- Deletes first, to free space ----
    await deps.guard?.();
    allSteps = planned.deletes.length + (deps.forget ? 3 : 2) * planned.adds.length;
    emit({
      phase: 'removing',
      fraction: allSteps ? 0 : 1,
      filesTotal: planned.deletes.length + planned.adds.length,
      filesDone: 0,
      bytesTotal: planned.bytesToAdd,
      what: kindOf(planned.adds.length ? planned.adds.map((a) => a.track) : planned.deletes),
    });
    for (const f of planned.deletes) {
      signal?.throwIfAborted();
      const abs = cardPath(mount, f.path);
      await assertInside(roots, abs);
      const st = await lookAt(mount, abs);
      if (st && st.size === f.size) {
        await unlink(abs);
        await unlink(appleDouble(abs)).catch(() => undefined);
        await removeIfEmpty(dirname(abs), topFolder(mount, f.path));
        tookOne();
      }
      songDone();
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
      let fetched = 0;
      let told = 0;
      emit({
        phase: 'downloading',
        current: named(album[0]!.track),
        fetchedBytes: undefined,
      });
      const { staged, ...stagedAlbum } = await stageAlbum(
        sourceOf(sources, album[0]!.track)!,
        album,
        {
          dir: stagingDir,
          preset,
          signal,
          delay: deps.retryDelay,
          findCover: deps.findCover,
          onTrackStaged: () => {
            step();
            emit();
          },
          onBytes: (bytes) => {
            fetched += bytes;
            // A few times a second is plenty for a number on screen.
            if (Date.now() - told < 250) return;
            told = Date.now();
            emit({ fetchedBytes: fetched });
          },
        },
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
              code: s.code,
            });
            songDone();
            continue;
          }
          emit({
            phase: 'copying',
            current: named(track),
            fetchedBytes: undefined,
          });
          const dest = cardPath(mount, s.add.path);
          await assertInside(roots, dest);
          const inTheWayOfIt = () => {
            const reason = 'a file is in the way';
            failed.push({ title: track.name, album: track.album, reason, code: 'in-the-way' });
            songDone();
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
          let written: { size: number; hash: string };
          try {
            written = await copyToCard(s.file, dest, {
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
            size: written.size,
            origin: { container: track.file.container, etag: track.stamp },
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
          unchecked.set(entry.path, written.hash);
          names.set(entry.path, named(track));
          added++;
          deps.onAdded?.(added);
          have.add(track.id);
          songDone({ bytesDone: progress.bytesDone + s.add.estimatedBytes });
        }
      } finally {
        await rm(stagingDir, { recursive: true, force: true });
      }
    }

    // ---- Read every new song back: a bad card takes a song without a word and loses it ----
    let damaged = 0;
    let notChecked = false;
    if (deps.forget && unchecked.size) {
      emit({ phase: 'checking', current: undefined, fetchedBytes: undefined });
      if (await deps.forget()) {
        const { cardId } = manifest;
        const stillThere = async () => {
          const list = await cards.read(mount).catch(() => 'damaged' as const);
          if (!list) throw Object.assign(new Error('the card is not there'), { code: 'ENODEV' });
          if (list !== 'damaged' && list.manifest.cardId !== cardId) throw new CardSwappedError();
        };
        // It was away for a moment: it must be the same card that came back.
        await stillThere();
        const lostFiles = new Set<string>();
        for (const f of manifest.files) {
          const hash = unchecked.get(f.path);
          if (!hash) continue;
          signal?.throwIfAborted();
          const abs = cardPath(mount, f.path);
          await assertInside(roots, abs);
          const name = names.get(f.path);
          emit({ current: name });
          if (await intact(abs, hash, stillThere)) unchecked.delete(f.path);
          else {
            lostFiles.add(f.path);
            have.delete(f.itemId);
            if (name) {
              added--;
              deps.onAdded?.(added);
            }
            failed.push({
              title: name?.title ?? f.path.split('/').at(-1)!,
              album: name?.album ?? '',
              reason: 'the card did not keep it',
              code: 'damaged',
            });
          }
          if (name) {
            step();
            emit();
          }
        }
        damaged = lostFiles.size;
        if (damaged) {
          await deps.guard?.();
          // Off the list first: a file that can't be deleted must not count as loaded.
          manifest = await cards.save(mount, {
            ...manifest,
            files: manifest.files.filter((f) => !lostFiles.has(f.path)),
          });
          for (const path of lostFiles) {
            const abs = cardPath(mount, path);
            await unlink(abs).catch(() => undefined);
            await unlink(appleDouble(abs)).catch(() => undefined);
            await removeIfEmpty(dirname(abs), topFolder(mount, path)).catch(() => undefined);
          }
        }
        unchecked.clear();
      } else notChecked = true;
    }

    emit({ phase: 'finishing', current: undefined, fetchedBytes: undefined });
    await deps.guard?.();
    let playlistFiles = manifest.playlists;
    let playlistsWritten = false;
    try {
      const appendOnly = new Set([...held.keys(), ...gainOnly(manifest)]);
      playlistFiles = await writePlaylists(manifest, playlists, mount, preset, pinned, appendOnly);
      playlistsWritten = true;
    } catch (err) {
      if (codeOf(err) !== 'ENOSPC') throw err;
      cardFull = true;
    }
    if (!cardFull) {
      try {
        manifest = await pruneFolderArt(manifest, deps);
        // Fetching covers from a server that has gone would only be waiting.
        if (!lost) manifest = await addFolderArt(manifest, deps);
      } catch (err) {
        if (codeOf(err) !== 'ENOSPC') throw err;
        cardFull = true;
      }
    }
    await cleanAppleDouble(mount, { ...manifest, playlists: playlistFiles }).catch((err) =>
      deps.log?.('warn', `AppleDouble cleanup failed: ${String(err)}`),
    );
    manifest = await cards.save(mount, {
      ...manifest,
      selections: manifest.selections.map((s) => {
        const ids = wanted.get(selectionKey(s));
        if (!ids) return s;
        const written = s.type !== 'Playlist' || playlistsWritten;
        return finishedPick(s, ids, have, bytes, { written, complete: !cardFull && !lost });
      }),
      playlists: playlistFiles,
      inProgress: null,
    });
    await rm(join(deps.stagingRoot, jobId), { recursive: true, force: true });
    if (damaged) return { status: 'card-bad', added, removed, failed, manifest };
    if (lost && !cardFull)
      return { status: 'server-lost', added, removed, failed: [], error: lost, manifest };
    const status = cardFull ? 'card-full' : 'done';
    return { status, added, removed, failed, notChecked, manifest };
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
