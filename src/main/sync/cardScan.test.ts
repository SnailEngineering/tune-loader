import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanCard } from './cardScan';

let mount: string;
beforeEach(async () => {
  mount = await mkdtemp(join(tmpdir(), 'scan-'));
});
afterEach(async () => {
  await rm(mount, { recursive: true, force: true });
});

describe('scanCard', () => {
  it('lists files with sizes, skips protected folders and symlinks', async () => {
    await mkdir(join(mount, 'Music', 'A'), { recursive: true });
    await writeFile(join(mount, 'Music', 'A', 'x.mp3'), 'abc');
    await mkdir(join(mount, '.offline-syncer'));
    await writeFile(join(mount, '.offline-syncer', 'manifest.json'), '{}');
    await mkdir(join(mount, 'System Volume Information'));
    await writeFile(join(mount, 'System Volume Information', 'x'), 'x');
    await symlink(tmpdir(), join(mount, 'Music', 'link'));
    expect(await scanCard(mount)).toEqual(new Map([['Music/A/x.mp3', 3]]));
  });

  it('reports names in NFC even when the filesystem returns NFD (macOS FAT)', async () => {
    const nfd = 'Café'.normalize('NFD');
    await mkdir(join(mount, 'Music', nfd), { recursive: true });
    await writeFile(join(mount, 'Music', nfd, `Señor.mp3`.normalize('NFD')), 'x');
    expect([...(await scanCard(mount)).keys()]).toEqual(['Music/Café/Señor.mp3'.normalize('NFC')]);
  });
});
