import { randomUUID } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SourceKind } from '@shared/schemas/common';
import {
  CardManifest,
  MANIFEST_SCHEMA,
  migrateManifest,
  type CardManifest as Manifest,
} from '@shared/schemas/manifest';
import { assertInside } from '../devices/confine';
import type { VolumeInfo } from '../devices/types';
import { atomicWriteJson, readJsonWithFallback, type ReadSource } from '../storage/atomicJson';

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
  ) {}

  async read(mount: string): Promise<{ manifest: Manifest; from: ReadSource } | null> {
    const read = await readJsonWithFallback(manifestPath(mount), migrateManifest);
    return read ? { manifest: read.value, from: read.from } : null;
  }

  /** A backup whose volume UUID matches this volume, for "Restore Kid's card?" (PLAN §3.4). */
  async findBackupFor(volume: VolumeInfo): Promise<Manifest | null> {
    if (!volume.volumeUuid) return null;
    let names: string[];
    try {
      names = await readdir(this.backupDir);
    } catch {
      return null;
    }
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      const read = await readJsonWithFallback(join(this.backupDir, name), migrateManifest);
      if (read?.value.volumeHint?.uuid === volume.volumeUuid) return read.value;
    }
    return null;
  }

  /** Write a brand-new manifest that makes this card belong to `owner`. */
  async claim(
    mount: string,
    volume: VolumeInfo,
    owner: CardOwner,
    server: { source: SourceKind; id: string; name: string },
    layout: Manifest['layout'],
  ): Promise<Manifest> {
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
    await this.write(mount, next);
    return next;
  }

  private async write(mount: string, manifest: Manifest): Promise<void> {
    const path = manifestPath(mount);
    await assertInside([join(mount, MANIFEST_DIR)], path);
    await atomicWriteJson(path, manifest);
    await mkdir(this.backupDir, { recursive: true });
    await atomicWriteJson(join(this.backupDir, `${manifest.cardId}.json`), manifest, {
      backup: false,
    });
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
