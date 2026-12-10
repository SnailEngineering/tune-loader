import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CardManifest } from '@shared/schemas/manifest';
import { removeOtherStuff, scanOtherStuff } from './otherStuff';

let root: string;
let card: string;

const manifest = {
  files: [{ path: 'Music/Sunny Band/Happy Songs (2019)/01 - Hi.mp3' }],
  playlists: [{ path: 'Playlists/Mix.m3u' }],
} as unknown as CardManifest;

async function put(rel: string, data: string | Buffer = 'x'): Promise<void> {
  const abs = join(card, ...rel.split('/'));
  await mkdir(join(abs, '..'), { recursive: true });
  await writeFile(abs, data);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'other-'));
  card = join(root, 'card');
  await mkdir(card);
  // Ours
  await put('Music/Sunny Band/Happy Songs (2019)/01 - Hi.mp3');
  await put('Playlists/Mix.m3u');
  await put('.offline-syncer/manifest.json', '{}');
  await put('.metadata_never_index', '');
  // Foreign album with tags, a song a kid dropped into our album folder, loose files
  const tagged = NodeID3.write({ album: 'Road Trip', artist: 'Dad Rock' }, Buffer.alloc(2048));
  await put('Old Stuff/Road Trip/01.mp3', tagged);
  await put('Old Stuff/Road Trip/02.mp3', 'abc');
  await put('Old Stuff/Road Trip/cover.jpg', 'jpg');
  await put('Music/Sunny Band/Happy Songs (2019)/bonus.mp3', 'bonus');
  await put('notes.txt', 'hello');
  // System/hidden things: never shown
  await put('System Volume Information/IndexerVolumeGuid', 'x');
  await put('.Trashes/501/old.mp3', 'x');
  await put('Old Stuff/Road Trip/._01.mp3', 'appledouble');
  // A symlink to outside the card
  await mkdir(join(root, 'outside'));
  await writeFile(join(root, 'outside', 'precious.mp3'), 'precious');
  await symlink(join(root, 'outside'), join(card, 'Linked'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('scanOtherStuff', () => {
  it('groups non-manifest files by folder, reads tags, skips ours, hidden and system items', async () => {
    const { items } = await scanOtherStuff(card, manifest);
    expect(items.map((i) => [i.path, i.kind, i.files, i.songs])).toEqual([
      ['Music/Sunny Band/Happy Songs (2019)', 'folder', 1, 1],
      ['notes.txt', 'file', 1, 0],
      ['Old Stuff/Road Trip', 'folder', 3, 2],
    ]);
    const trip = items.find((i) => i.path === 'Old Stuff/Road Trip')!;
    expect(trip).toMatchObject({ album: 'Road Trip', artist: 'Dad Rock', name: 'Road Trip' });
    expect(items.some((i) => i.path.startsWith('Linked'))).toBe(false);
  });
});

describe('removeOtherStuff', () => {
  it('removes only the picked groups, then their empty folders; never our files', async () => {
    const scan = await scanOtherStuff(card, manifest);
    const pick = (p: string) => scan.items.find((i) => i.path === p)!.id;
    const r = await removeOtherStuff(card, scan, [
      pick('Old Stuff/Road Trip'),
      pick('Music/Sunny Band/Happy Songs (2019)'),
    ]);
    expect(r.refused).toEqual([]);
    expect(r.removed).toHaveLength(4);
    expect(existsSync(join(card, 'Old Stuff'))).toBe(false); // folders gone, ._ junk too
    expect(existsSync(join(card, 'Music/Sunny Band/Happy Songs (2019)/01 - Hi.mp3'))).toBe(true);
    expect(existsSync(join(card, 'Music/Sunny Band/Happy Songs (2019)/bonus.mp3'))).toBe(false);
    expect(existsSync(join(card, 'notes.txt'))).toBe(true);
    expect(existsSync(join(root, 'outside', 'precious.mp3'))).toBe(true);
  });

  it('refuses a file changed since the scan', async () => {
    const scan = await scanOtherStuff(card, manifest);
    await utimes(join(card, 'notes.txt'), new Date(), new Date(Date.now() + 60_000));
    const id = scan.items.find((i) => i.path === 'notes.txt')!.id;
    const r = await removeOtherStuff(card, scan, [id]);
    expect(r.refused).toEqual([{ path: 'notes.txt', reason: 'changed since the scan' }]);
    expect(existsSync(join(card, 'notes.txt'))).toBe(true);
  });

  it('refuses when a scanned folder was swapped for a symlink out of the card', async () => {
    const scan = await scanOtherStuff(card, manifest);
    await rm(join(card, 'Old Stuff'), { recursive: true });
    await mkdir(join(root, 'outside', 'Road Trip'));
    await writeFile(join(root, 'outside', 'Road Trip', '02.mp3'), 'abc');
    await symlink(join(root, 'outside'), join(card, 'Old Stuff'));
    const id = scan.items.find((i) => i.path === 'Old Stuff/Road Trip')!.id;
    const r = await removeOtherStuff(card, scan, [id]);
    expect(r.removed).toEqual([]);
    expect(r.refused.map((x) => x.reason)).toContain('outside the card');
    expect(existsSync(join(root, 'outside', 'Road Trip', '02.mp3'))).toBe(true);
  });

  it('refuses protected items even if a forged scan lists them', async () => {
    const scan = await scanOtherStuff(card, manifest);
    const forged = {
      items: [
        ...scan.items,
        {
          id: 'x',
          kind: 'folder' as const,
          path: '.offline-syncer',
          name: '',
          songs: 0,
          files: 1,
          bytes: 2,
        },
      ],
      files: [
        ...scan.files,
        {
          rel: '.offline-syncer/manifest.json',
          real: '.offline-syncer/manifest.json',
          size: 2,
          mtimeMs: 0,
        },
      ],
    };
    const r = await removeOtherStuff(card, forged, ['x']);
    expect(r.refused).toEqual([{ path: '.offline-syncer/manifest.json', reason: 'protected' }]);
    expect(existsSync(join(card, '.offline-syncer', 'manifest.json'))).toBe(true);
  });
});
