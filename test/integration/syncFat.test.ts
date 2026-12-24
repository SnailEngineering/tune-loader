import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CardManifest } from '../../src/shared/schemas/manifest';
import { CardStore } from '../../src/main/cards/cardStore';
import type { VolumeInfo } from '../../src/main/devices/types';
import { JellyfinServer, type JellyfinSource } from '../../src/main/jellyfin/client';
import { scanCard } from '../../src/main/sync/cardScan';
import { runSync, type SyncDeps } from '../../src/main/sync/engine';
import { PRESETS } from '../../src/main/sync/presets';
import { devServer } from './devServer';

const creds = await devServer();
const suite = creds && process.platform === 'darwin' ? describe : describe.skip;

suite('sync onto a real FAT32 image (macOS integration)', () => {
  const base = mkdtempSync(join(tmpdir(), 'syncfat-'));
  const image = join(base, 'card.dmg');
  const label = `TLFAT${process.pid % 10000}`;
  let disk: string | null = null;
  let mount = '';
  let source: JellyfinSource;
  let manifest: CardManifest;
  let deps: SyncDeps;
  const albums = new Map<string, string>();

  beforeAll(async () => {
    execFileSync('hdiutil', [
      'create',
      '-quiet',
      '-size',
      '160m',
      '-fs',
      'MS-DOS FAT32',
      '-volname',
      label,
      '-layout',
      'MBRSPUD',
      image,
    ]);
    const out = execFileSync('hdiutil', ['attach', '-nobrowse', image], { encoding: 'utf8' });
    disk = /\/dev\/(disk\d+)\s/.exec(out)?.[1] ?? null;
    mount = /(\/Volumes\/\S+)\s*$/m.exec(out)?.[1] ?? '';
    expect(mount).toContain(label);

    const c = creds!;
    const s = new JellyfinServer({
      serverUrl: c.server,
      fetch,
      deviceId: 'tune-loader-fat-test',
      deviceName: 'int-test',
      appVersion: '0.0.1',
    });
    const info = await s.publicInfo();
    source = s.forUser(info.id, await s.signInWithPassword(c.kids[1]!.name, c.kids[1]!.password));
    for (const a of await source.listAlbums()) albums.set(a.name, a.id);
    const store = new CardStore(join(base, 'userData', 'cards'), '0.0.1');
    manifest = await store.claim(
      mount,
      { id: 'v', fsType: 'vfat', sizeBytes: 160e6 } as VolumeInfo,
      { profileId: 'p1', name: 'Ben', avatar: 'owl', color: '#3366FF' },
      { source: 'jellyfin', id: info.id, name: info.name },
      {
        preset: 'innioasis-y2',
        musicRoot: 'Music',
        asciiOnly: false,
        sanitizerVersion: 1,
      },
    );
    deps = {
      source,
      cards: store,
      mount,
      stagingRoot: join(base, 'staging'),
      preset: PRESETS['innioasis-y2']!,
      bitrate: 320_000,
      retryDelay: async () => {},
    };
  }, 60_000);

  afterAll(() => {
    if (disk) {
      try {
        execFileSync('diskutil', ['eject', disk], { stdio: 'ignore' });
      } catch {
        /* ignore */
      }
    }
    rmSync(base, { recursive: true, force: true });
  });

  const select = (name: string) => ({
    source: 'jellyfin' as const,
    serverId: source.serverId,
    type: 'MusicAlbum' as const,
    id: albums.get(name)!,
    name,
    addedAt: new Date().toISOString(),
  });

  it('writes the tricky-name album and the 2-disc album in track order on FAT32', async () => {
    const tricky = [...albums.keys()].find((n) => n.startsWith('Café'))!;
    const result = await runSync(
      { ...manifest, selections: [select(tricky), select('Double Trouble')] },
      deps,
    );
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.failed).toEqual([]);
    manifest = result.manifest;
    const paths = manifest.files.map((f) => f.path);
    for (const p of paths) {
      expect(p.length).toBeLessThanOrEqual(180);
      for (const part of p.split('/')) expect(part).not.toMatch(/[<>:"\\|?*]|[ .]$/);
    }
    // Directory order on FAT = creation order = play order (PLAN §5.5).
    const discDir = join(
      mount,
      paths
        .find((p) => p.includes('Double Trouble'))!
        .split('/')
        .slice(0, -1)
        .join('/'),
    );
    const entries = readdirSync(discDir).filter((f) => f.endsWith('.mp3'));
    expect(entries).toEqual([...entries].sort());
    expect(entries[0]).toMatch(/^1-01 - /);
    expect((await scanCard(mount)).size).toBeGreaterThanOrEqual(paths.length);

    // NFD names from macOS FAT must still match NFC manifest paths: re-running changes nothing.
    const again = await runSync(manifest, deps);
    expect(again).toMatchObject({ status: 'done', added: 0, removed: 0 });

    // No AppleDouble files next to our files, and Spotlight is told to stay away (PLAN §5.6).
    const all = [...(await scanCard(mount)).keys()];
    expect(all.filter((p) => p.split('/').pop()!.startsWith('._'))).toEqual([]);
    expect(all).toContain('.metadata_never_index');
  }, 120_000);

  it('stops cleanly with a consistent manifest when the card fills up mid-sync', async () => {
    let filled = false;
    const result = await runSync(
      {
        ...manifest,
        selections: [...manifest.selections, select('Happy Songs'), select('The Lion Story')],
      },
      {
        ...deps,
        onProgress: (p) => {
          if (p.phase === 'downloading' && !filled) {
            filled = true;
            // Someone else fills the card: leave ~200 KB free.
            const st = statfsSync(mount);
            writeFileSync(
              join(mount, 'filler.bin'),
              Buffer.alloc(Math.max(0, Number(st.bavail) * Number(st.bsize) - 200 * 1024)),
            );
          }
        },
      },
    );
    expect(result.status).toBe('card-full');
    if (result.status !== 'card-full') return;
    expect(result.manifest.inProgress).toBeNull();
    const onCard = await scanCard(mount);
    for (const f of result.manifest.files) expect(onCard.get(f.path)).toBe(f.size);
    rmSync(join(mount, 'filler.bin'));

    // After making room, the next sync finishes the job.
    const again = await runSync(result.manifest, deps);
    expect(again.status).toBe('done');
  }, 120_000);

  it('never writes over a file that isn’t ours, whatever its capitals', async () => {
    const dir = 'Music/Grown Up Band/Morning Coffee (2016)';
    const theirs = join(mount, dir, '01 - ESPRESSO.MP3');
    const result = await runSync(
      { ...manifest, selections: [...manifest.selections, select('Morning Coffee')] },
      {
        ...deps,
        onProgress: (p) => {
          // After the plan is made, before the song is copied.
          if (p.phase === 'downloading' && p.current?.album === 'Morning Coffee') {
            mkdirSync(join(mount, dir), { recursive: true });
            writeFileSync(theirs, 'theirs');
          }
        },
      },
    );
    expect(result).toMatchObject({
      status: 'done',
      failed: [{ title: 'Espresso', reason: 'a file is in the way' }],
    });
    expect(readFileSync(theirs, 'utf8')).toBe('theirs');
    if (result.status !== 'done') return;
    expect(result.manifest.inProgress).toBeNull();
    const latte = result.manifest.files.find((f) => f.path === `${dir}/02 - Latte.mp3`);
    expect(statSync(join(mount, latte!.path)).size).toBe(latte!.size);
  }, 120_000);
});
