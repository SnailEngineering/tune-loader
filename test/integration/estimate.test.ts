import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { selectionKey } from '../../src/shared/schemas/manifest';
import { CardStore } from '../../src/main/cards/cardStore';
import type { VolumeInfo } from '../../src/main/devices/types';
import { JellyfinServer } from '../../src/main/jellyfin/client';
import { runSync } from '../../src/main/sync/engine';
import { estimateTrackBytes, TAG_OVERHEAD } from '../../src/main/sync/estimate';
import { id3v2Size } from '../../src/main/sync/mp3';
import { plan } from '../../src/main/sync/planner';
import { PRESETS } from '../../src/main/sync/presets';
import { devServer } from './devServer';

/**
 * PLAN §5.8 "Space estimator". The fixture songs are 6 s long, so the fixed per-track allowance
 * for tags and art (124 KB) dwarfs them; for a real 4-minute song at 256k (~7.7 MB) it is ~1.5%.
 * So: the total must never under-estimate, and the audio estimate must be within 5%.
 */

const creds = await devServer();
const base = mkdtempSync(join(tmpdir(), 'estimate-int-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

async function syncWholeLibrary() {
  const c = creds!;
  const s = new JellyfinServer({
    serverUrl: c.server,
    fetch,
    deviceId: 'tune-loader-estimate-test',
    deviceName: 'int-test',
    appVersion: '0.0.1',
  });
  const info = await s.publicInfo();
  const kid = c.kids[1]!;
  const source = s.forUser(info.id, await s.signInWithPassword(kid.name, kid.password));
  const mount = join(base, 'CARD');
  await mkdir(mount);
  const store = new CardStore(join(base, 'userData'), '0.0.1');
  let manifest = await store.claim(
    mount,
    { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
    { profileId: 'p1', name: 'Ben', avatar: 'owl', color: '#3366FF' },
    { source: 'jellyfin', id: info.id, name: info.name },
    { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
  );
  const selections = (await source.listAlbums()).map((a) => ({
    source: 'jellyfin' as const,
    serverId: source.serverId,
    type: 'MusicAlbum' as const,
    id: a.id,
    name: a.name,
    addedAt: new Date().toISOString(),
  }));
  manifest = await store.save(mount, { ...manifest, selections });
  const preset = PRESETS['innioasis-y2']!;
  const desired = await Promise.all(
    selections.map(async (sel) => ({
      key: selectionKey(sel),
      tracks: await source.albumTracks(sel.id),
    })),
  );
  const planned = plan({
    desired,
    manifestFiles: [],
    card: new Map(),
    preset,
    asciiOnly: false,
    musicRoot: 'Music',
    bitrate: 320_000,
    maxTranscode: source.maxTranscodeBitrate,
    cluster: CLUSTER,
  });
  const result = await runSync(manifest, {
    source,
    cards: store,
    mount,
    stagingRoot: join(base, 'staging'),
    preset,
    bitrate: 320_000,
    retryDelay: async () => {},
  });
  return { mount, planned, result };
}

const CLUSTER = 32768;

it.skipIf(!creds)(
  'the space estimate never under-estimates and audio is within 5%',
  async () => {
    const { mount, planned, result } = await syncWholeLibrary();
    expect(result.status).toBe('done');
    if (result.status === 'too-big') return;
    expect(result.failed).toEqual([]);

    const onDisk = (p: string) => Math.ceil(statSync(join(mount, p)).size / CLUSTER) * CLUSTER;
    const actual = result.manifest.files.reduce((n, f) => n + onDisk(f.path), 0);

    // Audio alone: estimate without the fixed tag/art allowance vs the file minus its tags.
    let audioEst = 0;
    let audioReal = 0;
    for (const a of planned.adds) {
      const f = result.manifest.files.find((x) => x.itemId === a.track.id)!;
      const bytes = readFileSync(join(mount, f.path));
      audioEst +=
        estimateTrackBytes(a.track, a.output, { cluster: 1, withArt: false }) - TAG_OVERHEAD;
      audioReal += bytes.length - id3v2Size(bytes) - 128; // ID3v2 in front, ID3v1 at the end
    }
    console.log(
      `total estimate ${planned.bytesToAdd} vs on card ${actual}; audio ${audioEst} vs ${audioReal} over ${planned.adds.length} files`,
    );
    // Never under-estimate the total (that could overfill a card) …
    expect(planned.bytesToAdd).toBeGreaterThanOrEqual(actual);
    // … and the audio estimate, which dominates for real-length songs, is within 5%.
    expect(Math.abs(audioEst / audioReal - 1)).toBeLessThan(0.05);
  },
  300_000,
);
