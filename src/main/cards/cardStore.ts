import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { SourceKind } from '@shared/schemas/common';
import type { CardView } from '@shared/ipc';
import {
  CardManifest,
  MANIFEST_SCHEMA,
  migrateManifest,
  selectionKey,
  type CardManifest as Manifest,
} from '@shared/schemas/manifest';
import { assertInside, cardPath } from '../devices/confine';
import type { VolumeInfo } from '../devices/types';
import {
  atomicWriteJson,
  bakPath,
  readJsonWithFallback,
  tmpPath,
  type ReadSource,
} from '../storage/atomicJson';
import { scanCard } from '../sync/cardScan';

/**
 * Card identity and manifest I/O (PLAN §3.4, §5.7). A card is "ours" when
 * `<mount>/.offline-syncer/manifest.json` exists and validates. Every save also writes a backup
 * copy to `userData/cards/<cardId>.json` so a damaged card manifest can be recovered.
 */

export const MANIFEST_DIR = '.offline-syncer';
export const MANIFEST_FILE = 'manifest.json';

export const manifestPath = (mount: string) => join(mount, MANIFEST_DIR, MANIFEST_FILE);

const README = `This card is managed by Tune Loader.
Please don't delete or change this folder: it remembers whose card this is and which music
Tune Loader put on it. Everything else on the card is left alone.
`;

/**
 * What the card says about itself. Only `none` may be claimed: a list we can't make sense of is
 * still a list, and writing over it would lose what is on the card.
 */
export type Inspection =
  | { state: 'ok'; manifest: Manifest; from: ReadSource }
  | { state: 'none' | 'newer' | 'unreadable' }
  /** `cardId` is what the damaged text still says, if anything. */
  | { state: 'damaged'; cardId?: string };

/** The card's list is one we must not write over. */
export class CardListError extends Error {
  constructor(readonly state: Inspection['state']) {
    super(`the card's list is ${state}`);
    this.name = 'CardListError';
  }
}

/** A different card is where ours was (two cards can mount under one name). */
export class CardSwappedError extends Error {
  constructor() {
    super('a different card is in its place');
    this.name = 'CardSwappedError';
  }
}

// Our writer puts `schema` and `cardId` first, so both show even in a cut off or newer file.
const SCHEMA_IN_TEXT = /"schema"\s*:\s*(\d+)/;
const CARD_ID_IN_TEXT = /"cardId"\s*:\s*"([0-9a-f-]{36})"/;
const HEAD_BYTES = 1024;

/** How many of a copy's songs are looked for on the card before judging it. */
const CHECKED_FILES = 200;

/** Where the damaged list files are put by, next to where they were. */
const ASIDE = [
  [(p: string) => p, 'manifest.damaged.json'],
  [bakPath, 'manifest.damaged.bak.json'],
  [tmpPath, 'manifest.damaged.tmp.json'],
] as const;

const isNewer = (schema: unknown) => typeof schema === 'number' && schema > MANIFEST_SCHEMA;

type Candidate =
  | { kind: 'absent' | 'unreadable' | 'newer' }
  | { kind: 'invalid'; cardId?: string }
  | { kind: 'valid'; manifest: Manifest; from: ReadSource };

/** One of the list files, and why it is no good if it isn't. */
async function candidate(path: string, from: ReadSource): Promise<Candidate> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    // Only "no such file" means there is none. A failing card must never look like a new one.
    const gone = (err as NodeJS.ErrnoException).code === 'ENOENT';
    return { kind: gone ? 'absent' : 'unreadable' };
  }
  try {
    const raw: unknown = JSON.parse(text);
    if (isNewer((raw as { schema?: unknown } | null)?.schema)) return { kind: 'newer' };
    return { kind: 'valid', manifest: migrateManifest(raw), from };
  } catch {
    if (isNewer(Number(SCHEMA_IN_TEXT.exec(text)?.[1]))) return { kind: 'newer' };
    return { kind: 'invalid', cardId: CARD_ID_IN_TEXT.exec(text)?.[1] };
  }
}

export interface CardOwner {
  profileId: string;
  name: string;
  avatar: string;
  color: string;
  account?: { source: SourceKind; serverId: string; userId: string };
}

export class CardStore {
  constructor(
    private readonly backupDir: string,
    private readonly appVersion: string,
    private readonly now: () => Date = () => new Date(),
    private readonly log?: (level: 'warn', message: string) => void,
  ) {}

  /** The list, or null on a card without one. Throws `CardListError` for one we can't use. */
  async read(mount: string): Promise<{ manifest: Manifest; from: ReadSource } | null> {
    const found = await this.inspect(mount);
    if (found.state === 'none') return null;
    if (found.state !== 'ok') throw new CardListError(found.state);
    return { manifest: found.manifest, from: found.from };
  }

  async inspect(mount: string): Promise<Inspection> {
    const path = manifestPath(mount);
    const main = await candidate(path, 'primary');
    // A good main file wins. A newer one must not be passed over for an older copy.
    if (main.kind === 'valid') return { state: 'ok', manifest: main.manifest, from: main.from };
    if (main.kind === 'newer' || main.kind === 'unreadable') return { state: main.kind };
    const all = [
      main,
      await candidate(bakPath(path), 'backup'),
      await candidate(tmpPath(path), 'tmp'),
    ];
    for (const kind of ['unreadable', 'newer'] as const)
      if (all.some((c) => c.kind === kind)) return { state: kind };
    for (const c of all)
      if (c.kind === 'valid') return { state: 'ok', manifest: c.manifest, from: c.from };
    if (all.every((c) => c.kind === 'absent')) return { state: 'none' };
    const cardId = all.flatMap((c) => (c.kind === 'invalid' && c.cardId ? [c.cardId] : []))[0];
    return { state: 'damaged', cardId };
  }

  /**
   * The copy on this computer that best matches the card: by the ID a damaged list still shows,
   * else by volume UUID. Best is most songs still there, then newest; one that lists songs when
   * none are there belongs to a card since wiped, or to another.
   */
  async findBackupFor(
    mount: string,
    volume: VolumeInfo,
    cardId?: string,
  ): Promise<Manifest | null> {
    const names = await readdir(this.backupDir).catch(() => []);
    const all: Manifest[] = [];
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      const read = await readJsonWithFallback(join(this.backupDir, name), migrateManifest);
      if (read) all.push(read.value);
    }
    let candidates = all.filter((m) => m.cardId === cardId);
    if (!candidates.length && volume.volumeUuid)
      candidates = all.filter((m) => m.volumeHint?.uuid === volume.volumeUuid);

    let best: { manifest: Manifest; found: number } | null = null;
    for (const manifest of candidates) {
      let found = 0;
      for (const f of manifest.files.slice(0, CHECKED_FILES)) {
        const st = await lstat(cardPath(mount, f.path)).catch(() => null);
        if (st?.isFile() && st.size === f.size) found++;
      }
      // A copy of a list with no songs proves nothing but its ID: offer it to that card only.
      if (!found && (manifest.files.length || manifest.cardId !== cardId)) continue;
      const better =
        !best ||
        found > best.found ||
        (found === best.found && manifest.updatedAt > best.manifest.updatedAt);
      if (better) best = { manifest, found };
    }
    return best?.manifest ?? null;
  }

  /** What to ask about a card without a usable list: "Is this Ava's card?" */
  async restorable(
    mount: string,
    volume: VolumeInfo,
    found: Inspection,
  ): Promise<CardView['restorable']> {
    if (found.state !== 'none' && found.state !== 'damaged') return null;
    const cardId = found.state === 'damaged' ? found.cardId : undefined;
    const backup = await this.findBackupFor(mount, volume, cardId);
    if (!backup) return null;
    const { name, avatar, color } = backup.owner;
    return { name, avatar, color, songs: backup.files.length };
  }

  /**
   * Put a card's list back from this computer's copy; null if there is none for it. The copy may
   * be older than the card, so it keeps only what is seen on the card and no wish to delete:
   * loading it afterwards removes and overwrites nothing.
   */
  async restore(mount: string, volume: VolumeInfo): Promise<Manifest | null> {
    const found = await this.inspect(mount);
    if (found.state !== 'none' && found.state !== 'damaged') throw new CardListError(found.state);
    const cardId = found.state === 'damaged' ? found.cardId : undefined;
    const backup = await this.findBackupFor(mount, volume, cardId);
    if (!backup) return null;

    const card = await scanCard(mount);
    const picks = new Set(backup.selections.map(selectionKey));
    // A file no pick asks for would be deleted by the next load: leave it off the list.
    const files = backup.files
      .filter((f) => card.get(f.path) === f.size)
      .map((f) => ({ ...f, ownedBy: f.ownedBy.filter((k) => picks.has(k)) }))
      .filter((f) => f.ownedBy.length);
    // So would a folder picture without songs of ours beside it.
    const folders = new Set(files.map((f) => posix.dirname(f.path)));
    const manifest = CardManifest.parse({
      ...backup,
      updatedAt: this.now().toISOString(),
      volumeHint: { uuid: volume.volumeUuid, fs: volume.fsType, sizeBytes: volume.sizeBytes },
      // Nor what it says was loaded: that gets checked again.
      selections: backup.selections.map((s) => ({
        ...s,
        remove: undefined,
        content: undefined,
        loaded: undefined,
        failedSongs: undefined,
      })),
      files,
      // A load rewrites or deletes listed playlists, and this computer can't tell whether they
      // changed. Unlisted, one is taken back only if it already says what we would write.
      playlists: [],
      artwork: backup.artwork?.filter(
        (a) => card.get(a.path) === a.size && folders.has(posix.dirname(a.path)),
      ),
      removeOther: undefined,
      inProgress: null,
    } satisfies Manifest);
    await this.setAside(mount);
    await this.prepareCard(mount);
    await this.write(mount, manifest);
    return manifest;
  }

  /** A damaged card with no copy to restore: a grown-up makes it new again (music stays). */
  async startOver(
    mount: string,
    volume: VolumeInfo,
    owner: CardOwner,
    server: { source: SourceKind; id: string; name: string },
    layout: Manifest['layout'],
  ): Promise<Manifest> {
    const { state } = await this.inspect(mount);
    if (state !== 'damaged') throw new CardListError(state);
    await this.setAside(mount);
    for (const [from] of ASIDE) await rm(from(manifestPath(mount)), { force: true });
    return this.claim(mount, volume, owner, server, layout);
  }

  /** Copy the unusable list files before writing over them. */
  private async setAside(mount: string): Promise<void> {
    const dir = join(mount, MANIFEST_DIR);
    for (const [from, name] of ASIDE) {
      const to = join(dir, name);
      await assertInside([dir], to);
      try {
        await copyFile(from(manifestPath(mount)), to);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw err;
      }
      const fh = await open(to, 'r+');
      try {
        await fh.sync();
      } finally {
        await fh.close();
      }
    }
  }

  /** Write a brand-new manifest that makes this card belong to `owner`. */
  async claim(
    mount: string,
    volume: VolumeInfo,
    owner: CardOwner,
    server: { source: SourceKind; id: string; name: string },
    layout: Manifest['layout'],
  ): Promise<Manifest> {
    const { state } = await this.inspect(mount);
    if (state !== 'none') throw new CardListError(state);
    const stamp = this.now().toISOString();
    const manifest = CardManifest.parse({
      schema: MANIFEST_SCHEMA,
      app: { name: 'offline-syncer', version: this.appVersion },
      cardId: randomUUID(),
      owner,
      servers: [server],
      createdAt: stamp,
      updatedAt: stamp,
      volumeHint: { uuid: volume.volumeUuid, fs: volume.fsType, sizeBytes: volume.sizeBytes },
      layout,
      selections: [],
      files: [],
      playlists: [],
      inProgress: null,
    } satisfies Manifest);
    await this.prepareCard(mount);
    await this.write(mount, manifest);
    return manifest;
  }

  /** Persist a changed manifest (bumps updatedAt) to the card and the userData backup. */
  async save(mount: string, manifest: Manifest): Promise<Manifest> {
    const next = CardManifest.parse({ ...manifest, updatedAt: this.now().toISOString() });
    await this.refuseOtherList(mount, next.cardId);
    await this.write(mount, next);
    return next;
  }

  /**
   * The list on the card may have changed since we read it. A damaged or missing one is fine to
   * write over (ours is good); a newer one, or another card's, is not.
   */
  async refuseOtherList(mount: string, cardId: string): Promise<void> {
    let head: string;
    try {
      const fh = await open(manifestPath(mount), 'r');
      try {
        const { buffer, bytesRead } = await fh.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
        head = buffer.toString('utf8', 0, bytesRead);
      } finally {
        await fh.close();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    if (isNewer(Number(SCHEMA_IN_TEXT.exec(head)?.[1]))) throw new CardListError('newer');
    const found = CARD_ID_IN_TEXT.exec(head)?.[1];
    if (found && found !== cardId) throw new CardSwappedError();
  }

  private async write(mount: string, manifest: Manifest): Promise<void> {
    const path = manifestPath(mount);
    await assertInside([join(mount, MANIFEST_DIR)], path);
    await atomicWriteJson(path, manifest);
    // The card's list is what counts; a full disk here must not fail the load.
    try {
      await mkdir(this.backupDir, { recursive: true });
      await atomicWriteJson(join(this.backupDir, `${manifest.cardId}.json`), manifest, {
        backup: false,
      });
    } catch (err) {
      this.log?.('warn', `could not keep a copy of the card's list: ${String(err)}`);
    }
  }

  private async prepareCard(mount: string): Promise<void> {
    const dir = join(mount, MANIFEST_DIR);
    await mkdir(dir, { recursive: true });
    await assertInside([dir], join(dir, 'README.txt'));
    await writeFile(join(dir, 'README.txt'), README, 'utf8');
    // Keep Spotlight from indexing (and littering) the card on macOS (PLAN §5, Phase 3).
    await writeFile(join(mount, '.metadata_never_index'), '', { flag: 'a' }).catch(() => undefined);
  }
}
