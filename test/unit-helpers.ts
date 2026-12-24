import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import NodeID3 from 'node-id3';
import type { ContentSource } from '../src/main/sources/contentSource';
import type { Track } from '../src/shared/library';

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
