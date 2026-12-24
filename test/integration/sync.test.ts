import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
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
const suite = creds ? describe : describe.skip;

suite('sync engine against the dev server (integration)', () => {
  const base = mkdtempSync(join(tmpdir(), 'sync-int-'));
  const mount = join(base, 'CARD');
  const store = new CardStore(join(base, 'userData', 'cards'), '0.0.1');
  let source: JellyfinSource;
  let manifest: CardManifest;
  let deps: SyncDeps;
  const albums = new Map<string, string>();

  beforeAll(async () => {
    const c = creds!;
    const s = new JellyfinServer({
      serverUrl: c.server,
      fetch,
      deviceId: 'tune-loader-sync-test',
      deviceName: 'int-test',
      appVersion: '0.0.1',
    });
    const info = await s.publicInfo();
    const kid = c.kids[1]!;
    source = s.forUser(info.id, await s.signInWithPassword(kid.name, kid.password));
    for (const a of await source.listAlbums()) albums.set(a.name, a.id);
    await mkdir(mount);
    const volume = {
      id: 'v',
      volumeUuid: 'UUID-SYNC',
      fsType: 'vfat',
      sizeBytes: 32e9,
    } as VolumeInfo;
    manifest = await store.claim(
      mount,
      volume,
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
  });

  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const select = (name: string) => ({
    source: 'jellyfin' as const,
    serverId: source.serverId,
    type: 'MusicAlbum' as const,
    id: albums.get(name)!,
    name,
    addedAt: new Date().toISOString(),
  });

  it('syncs a FLAC album (transcoded) and an MP3 album (copied) with tags and art', async () => {
    const phases = new Set<string>();
    const result = await runSync(
      { ...manifest, selections: [select('Happy Songs'), select('The Lion Story')] },
      { ...deps, onProgress: (p) => phases.add(p.phase) },
    );
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.failed).toEqual([]);
    manifest = result.manifest;
    expect(manifest.inProgress).toBeNull();
    expect([...phases]).toEqual(
      expect.arrayContaining(['preparing', 'downloading', 'copying', 'finishing']),
    );

    const files = [...(await scanCard(mount)).keys()].filter((p) => p.startsWith('Music/')).sort();
    expect(files).toContain('Music/Sunny Band/Happy Songs (2019)/01 - Good Morning Sun.mp3');
    expect(files.some((f) => f.startsWith('Music/Lion Pride/The Lion Story (1994)/'))).toBe(true);
    expect(manifest.files).toHaveLength(files.filter((f) => f.endsWith('.mp3')).length);
    expect(files.filter((f) => f.endsWith('/folder.jpg'))).toHaveLength(2);

    const flac = manifest.files.find((f) => f.path.endsWith('01 - Good Morning Sun.mp3'))!;
    expect(flac.output).toMatchObject({ codec: 'mp3', transcoded: true, bitrate: 256_000 });
    const mp3 = manifest.files.find((f) => f.path.startsWith('Music/Lion Pride/'))!;
    expect(mp3.output.transcoded).toBe(false);

    const abs = join(mount, flac.path);
    const buf = readFileSync(abs);
    expect(buf[3]).toBe(3); // ID3v2.3
    const tags = NodeID3.read(buf);
    expect(tags).toMatchObject({
      title: 'Good Morning Sun',
      album: 'Happy Songs',
      performerInfo: 'Sunny Band',
      year: '2019',
    });
    expect(typeof tags.image === 'object' && tags.image.imageBuffer.length > 1000).toBe(true);
    const probe = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate', '-of', 'compact', abs],
      { encoding: 'utf8' },
    );
    expect(probe).toContain('codec_name=mp3');
    expect(probe).toContain('sample_rate=44100');
  });

  it('re-running is a no-op', async () => {
    const before = await scanCard(mount);
    const result = await runSync(manifest, deps);
    expect(result).toMatchObject({ status: 'done', added: 0, removed: 0 });
    expect(await scanCard(mount)).toEqual(before);
  });

  it('puts back a song the kid deleted on the player', async () => {
    const f = manifest.files[0]!;
    unlinkSync(join(mount, f.path));
    const result = await runSync(manifest, deps);
    expect(result).toMatchObject({ status: 'done', added: 1, removed: 0 });
    expect(existsSync(join(mount, f.path))).toBe(true);
    if (result.status === 'done') manifest = result.manifest;
  });

  it('removing an album deletes only our files and leaves foreign files', async () => {
    const lionDir = join(mount, 'Music', 'Lion Pride', 'The Lion Story (1994)');
    writeFileSync(join(lionDir, 'my-own-recording.mp3'), 'not ours');
    const result = await runSync(
      { ...manifest, selections: manifest.selections.filter((s) => s.name !== 'The Lion Story') },
      deps,
    );
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.removed).toBeGreaterThan(0);
    expect(existsSync(join(lionDir, 'my-own-recording.mp3'))).toBe(true);
    expect(result.manifest.files.every((f) => !f.path.startsWith('Music/Lion Pride/'))).toBe(true);
    manifest = result.manifest;
  });

  it('a playlist writes Playlists/<name>.m3u pointing at songs on the card', async () => {
    const playlists = await source.listPlaylists();
    const car = playlists.find((p) => p.name === 'Car Songs')!;
    const result = await runSync(
      {
        ...manifest,
        selections: [
          ...manifest.selections,
          {
            source: 'jellyfin',
            serverId: source.serverId,
            type: 'Playlist',
            id: car.id,
            name: car.name,
            addedAt: new Date().toISOString(),
          },
        ],
      },
      deps,
    );
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    manifest = result.manifest;
    expect(manifest.playlists).toHaveLength(1);
    const text = readFileSync(join(mount, manifest.playlists[0]!.path), 'utf8');
    const refs = text.split('\r\n').filter((l) => l.startsWith('../'));
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(existsSync(join(mount, 'Playlists', r))).toBe(true);
  });

  it('removing everything leaves no empty album folders', async () => {
    const result = await runSync({ ...manifest, selections: [] }, deps);
    expect(result.status).toBe('done');
    expect(existsSync(join(mount, 'Music', 'Sunny Band'))).toBe(false);
    expect(existsSync(join(mount, 'Music', 'Lion Pride'))).toBe(true); // still holds the foreign file
    expect(existsSync(join(mount, 'Playlists', 'Car Songs.m3u'))).toBe(false);
  });
});
