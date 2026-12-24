import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import NodeID3 from 'node-id3';
import { CardStore } from '../src/main/cards/cardStore';
import type { VolumeInfo } from '../src/main/devices/types';
import type { ContentSource } from '../src/main/sources/contentSource';
import type { SyncDeps } from '../src/main/sync/engine';
import { PRESETS } from '../src/main/sync/presets';
import type { Track } from '../src/shared/library';
import type { CardManifest } from '../src/shared/schemas/manifest';

export const FIXTURES = resolve(import.meta.dirname, 'fixtures/music');
export const COVER = readFileSync(join(FIXTURES, 'cover.jpg'));

/** Put a 3-second MP3 with the given tags (none = untagged) at `root/rel`. */
export function song(root: string, rel: string, tags?: NodeID3.Tags): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  copyFileSync(join(FIXTURES, 'tone.mp3'), abs);
  if (tags && NodeID3.write(tags, abs) !== true) throw new Error(`could not tag ${rel}`);
}

export function copyFixture(name: string, root: string, rel: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  copyFileSync(join(FIXTURES, name), join(root, rel));
}

const TONE = readFileSync(join(FIXTURES, 'tone.mp3'));

/** A song in an album named after its ID, as a source would list it. */
export function fakeTrack(album: string, n: number): Track {
  return {
    source: 'folder',
    serverId: 's',
    id: `${album}-${n}`,
    albumId: album,
    album,
    name: `Song ${n}`,
    artists: ['Band'],
    albumArtist: 'Band',
    trackNumber: n,
    genres: [],
    durationMs: 0,
    file: { container: 'mp3', codec: 'mp3', sizeBytes: TONE.length },
  };
}

/** A source holding these albums and playlists; every song is the same tone. */
export function fakeSource(
  albums: Record<string, Track[]>,
  playlists: Record<string, Track[]> = {},
): ContentSource {
  return {
    kind: 'folder',
    serverId: 's',
    albumTracks: async (id: string) => albums[id] ?? [],
    playlistEntries: async (id: string) =>
      (playlists[id] ?? []).map((track) => ({ entryId: track.id, track })),
    fetchAudio: async () => new Response(new Uint8Array(TONE)),
    fetchCover: async () => new Response(new Uint8Array(COVER)),
  } as unknown as ContentSource;
}

type Pick = CardManifest['selections'][number];

export function fakePick(type: Pick['type'], id: string): Pick {
  return {
    source: 'folder',
    serverId: 's',
    type,
    id,
    name: id,
    addedAt: new Date().toISOString(),
  };
}

/** A folder standing in for a claimed card, and what the engine needs to load it. */
export async function claimedCard(source: ContentSource) {
  const base = mkdtempSync(join(tmpdir(), 'tune-loader-card-'));
  const mount = join(base, 'card');
  mkdirSync(mount);
  const store = new CardStore(join(base, 'cards'), '0.0.1');
  const manifest = await store.claim(
    mount,
    { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
    { profileId: 'p1', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
    { source: 'folder', id: 's', name: 'Music' },
    { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
  );
  const deps: SyncDeps = {
    source,
    cards: store,
    mount,
    stagingRoot: join(base, 'staging'),
    preset: PRESETS['innioasis-y2']!,
    bitrate: 320_000,
    retryDelay: async () => {},
  };
  const picking = (...selections: Pick[]): CardManifest => ({ ...manifest, selections });
  return { base, mount, store, manifest, deps, picking };
}
