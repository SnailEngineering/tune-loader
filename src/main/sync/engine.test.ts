import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CardManifest } from '@shared/schemas/manifest';
import { cleanAppleDouble } from './engine';

let mount: string;
beforeEach(async () => {
  mount = await mkdtemp(join(tmpdir(), 'ad-'));
});
afterEach(async () => {
  await rm(mount, { recursive: true, force: true });
});

describe('cleanAppleDouble', () => {
  it('removes ._ companions of our files and folders only', async () => {
    await mkdir(join(mount, 'Music', 'Band', 'Album'), { recursive: true });
    const touch = (p: string) => writeFile(join(mount, p), 'x');
    await touch('Music/Band/Album/01 - A.mp3');
    await touch('Music/Band/Album/._01 - A.mp3');
    await touch('Music/Band/._Album');
    await touch('Music/._Band');
    await touch('._Music');
    await touch('Music/Band/Album/theirs.mp3');
    await touch('Music/Band/Album/._theirs.mp3');
    await touch('._DCIM');
    const manifest = {
      layout: { musicRoot: 'Music' },
      files: [{ path: 'Music/Band/Album/01 - A.mp3' }],
      playlists: [],
    } as unknown as CardManifest;
    expect(await cleanAppleDouble(mount, manifest)).toBe(4);
    expect(existsSync(join(mount, 'Music/Band/Album/._theirs.mp3'))).toBe(true);
    expect(existsSync(join(mount, '._DCIM'))).toBe(true);
    expect(existsSync(join(mount, '._Music'))).toBe(false);
  });
});
