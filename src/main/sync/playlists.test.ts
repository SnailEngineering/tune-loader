import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Track } from '@shared/library';
import type { CardManifest } from '@shared/schemas/manifest';
import { renderM3u, writePlaylists } from './playlists';
import { PRESETS } from './presets';

let mount: string;
beforeEach(async () => {
  mount = await mkdtemp(join(tmpdir(), 'pl-'));
  await mkdir(join(mount, 'Music'));
});
afterEach(async () => {
  await rm(mount, { recursive: true, force: true });
});

const track = (id: string, name: string): Track => ({
  source: 'jellyfin',
  serverId: 's',
  id,
  albumId: 'a',
  album: 'A',
  name,
  artists: ['Band'],
  albumArtist: 'Band',
  genres: [],
  durationMs: 61_400,
  file: { container: 'mp3' },
});

const manifest = (over: Partial<CardManifest> = {}): CardManifest =>
  ({
    layout: { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    files: [
      { path: 'Music/Band/A/01 - One.mp3', itemId: 't1' },
      { path: 'Music/Band/A/02 - Two.mp3', itemId: 't2' },
    ],
    playlists: [],
    ...over,
  }) as CardManifest;

describe('renderM3u', () => {
  it('writes EXTM3U with relative paths and CRLF', () => {
    expect(renderM3u([{ path: 'Music/A/01.mp3', seconds: 61.4, artist: 'X', title: 'Y' }])).toBe(
      '#EXTM3U\r\n#EXTINF:61,X - Y\r\n../Music/A/01.mp3\r\n',
    );
  });
});

describe('writePlaylists', () => {
  it('lists only songs on the card, in playlist order, and removes stale playlists', async () => {
    const out = await writePlaylists(
      manifest(),
      [
        {
          source: 'jellyfin',
          id: 'p1',
          serverId: 's',
          name: 'Car Songs: Best?',
          tracks: [track('t2', 'Two'), track('missing', 'Nope'), track('t1', 'One')],
        },
      ],
      mount,
      PRESETS['innioasis-y2']!,
    );
    expect(out).toEqual([
      { source: 'jellyfin', serverId: 's', id: 'p1', path: 'Playlists/Car Songs_ Best_.m3u' },
    ]);
    const text = readFileSync(join(mount, out[0]!.path), 'utf8');
    expect(text.split('\r\n').filter((l) => l.startsWith('../'))).toEqual([
      '../Music/Band/A/02 - Two.mp3',
      '../Music/Band/A/01 - One.mp3',
    ]);

    const gone = await writePlaylists(
      manifest({ playlists: out }),
      [],
      mount,
      PRESETS['innioasis-y2']!,
    );
    expect(gone).toEqual([]);
    expect(existsSync(join(mount, out[0]!.path))).toBe(false);
  });

  it('keeps the same file name when the playlist is renamed', async () => {
    const prev = [
      { source: 'jellyfin' as const, serverId: 's', id: 'p1', path: 'Playlists/Old Name.m3u' },
    ];
    const out = await writePlaylists(
      manifest({ playlists: prev }),
      [{ source: 'jellyfin', id: 'p1', serverId: 's', name: 'New Name', tracks: [] }],
      mount,
      PRESETS['innioasis-y2']!,
    );
    expect(out[0]!.path).toBe('Playlists/Old Name.m3u');
  });

  it('writes nothing for presets without playlist support', async () => {
    const out = await writePlaylists(
      manifest(),
      [{ source: 'jellyfin', id: 'p1', serverId: 's', name: 'X', tracks: [] }],
      mount,
      PRESETS['very-basic']!,
    );
    expect(out).toEqual([]);
  });
});

describe('playlist files that are not ours', () => {
  const car = { source: 'jellyfin' as const, serverId: 's', id: 'p', name: 'Car' };
  const wanted = [{ ...car, tracks: [track('t1', 'One')] }];
  const preset = PRESETS['innioasis-y2']!;
  const at = (name: string) => join(mount, 'Playlists', name);

  it('are never written over, whatever their case', async () => {
    await mkdir(join(mount, 'Playlists'));
    await writeFile(at('car.M3U'), 'the family made this');
    const result = await writePlaylists(manifest(), wanted, mount, preset);
    expect(result.map((p) => p.path)).toEqual(['Playlists/Car (2).m3u']);
    expect(readFileSync(at('car.M3U'), 'utf8')).toBe('the family made this');
  });

  it('are taken as ours when they already say exactly what we would write', async () => {
    // A load cut off after writing the playlist, before the card's list recorded it.
    await writePlaylists(manifest(), wanted, mount, preset);
    const result = await writePlaylists(manifest(), wanted, mount, preset);
    expect(result.map((p) => p.path)).toEqual(['Playlists/Car.m3u']);
    expect(existsSync(at('Car (2).m3u'))).toBe(false);
  });

  it('do not push a playlist off its own file', async () => {
    const [first] = await writePlaylists(manifest(), wanted, mount, preset);
    const twin = { ...car, id: 'q', tracks: [track('t2', 'Two')] };
    const listed = manifest({ playlists: [first!] });
    const result = await writePlaylists(listed, [twin, ...wanted], mount, preset);
    expect(result.map((p) => p.path)).toEqual(['Playlists/Car (2).m3u', 'Playlists/Car.m3u']);
  });
});
