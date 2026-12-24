import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import type { CardManifest } from '@shared/schemas/manifest';
import { CardStore } from '../cards/cardStore';
import type { VolumeInfo } from '../devices/types';
import type { ContentSource } from '../sources/contentSource';
import { cleanAppleDouble, runSync } from './engine';
import { PRESETS } from './presets';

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

describe('runSync guard', () => {
  it('stops between albums, writing and deleting nothing more', async () => {
    const mp3 = readFileSync('test/fixtures/music/tone.mp3');
    const card = join(mount, 'card');
    await mkdir(card);
    const cards = new CardStore(join(mount, 'backups'), '0.0.1');
    const claimed = await cards.claim(
      card,
      { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
      { profileId: 'p', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
      { source: 'folder', id: 's', name: 'music' },
      { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    );
    const track = (album: string) =>
      ({
        source: 'folder',
        serverId: 's',
        id: `${album}-1`,
        albumId: album,
        album,
        name: 'Song',
        artists: ['Band'],
        albumArtist: 'Band',
        trackNumber: 1,
        genres: [],
        durationMs: 0,
        file: { container: 'mp3', codec: 'mp3', sizeBytes: mp3.length },
      }) as Track;
    const source = {
      kind: 'folder',
      serverId: 's',
      albumTracks: async (id: string) => [track(id)],
      fetchAudio: async () => new Response(new Uint8Array(mp3)),
      fetchCover: async () => Promise.reject(new Error('none')),
    } as unknown as ContentSource;
    const selections = ['First', 'Second'].map((id) => ({
      source: 'folder' as const,
      serverId: 's',
      type: 'MusicAlbum' as const,
      id,
      name: id,
      addedAt: new Date().toISOString(),
    }));
    const songs = () =>
      readdirSync(join(card, 'Music'), { recursive: true }).filter((n) =>
        String(n).endsWith('.mp3'),
      );
    // Refuses as soon as the first album is on the card.
    const guard = async () => {
      if (existsSync(join(card, 'Music')) && songs().length) throw new Error('not this drive');
    };
    const run = runSync(
      { ...claimed, selections },
      {
        source,
        cards,
        mount: card,
        stagingRoot: join(mount, 'staging'),
        preset: PRESETS['innioasis-y2']!,
        bitrate: 320_000,
        guard,
      },
    );
    await expect(run).rejects.toThrow('not this drive');
    expect(songs()).toHaveLength(1);
    expect(existsSync(join(card, 'Playlists'))).toBe(false);
  });
});
