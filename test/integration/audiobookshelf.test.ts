import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AbsSession, absSignIn, absStatus } from '../../src/main/audiobookshelf/client';
import { AudiobookshelfSource } from '../../src/main/audiobookshelf/source';
import { scanOtherStuff } from '../../src/main/cards/otherStuff';
import { CardStore } from '../../src/main/cards/cardStore';
import { FfmpegConverter, ffmpegCandidates } from '../../src/main/convert/ffmpeg';
import type { VolumeInfo } from '../../src/main/devices/types';
import { runSync } from '../../src/main/sync/engine';
import { mp3Duration } from '../../src/main/sync/mp3';
import { PRESETS } from '../../src/main/sync/presets';

interface Creds {
  server: string;
  kid: { username: string; password: string };
}
const file = '.dev/audiobookshelf/credentials.json';
const creds = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Creds) : null;
const up =
  creds &&
  (await absStatus(fetch, creds.server).then(
    () => true,
    () => false,
  ));

describe.skipIf(!up)('AudiobookshelfSource against the dev server (integration)', () => {
  const base = mkdtempSync(join(tmpdir(), 'abs-int-'));
  let source: AudiobookshelfSource;
  const tempRoot = join(base, 'converting');
  beforeAll(async () => {
    const { server, kid } = creds!;
    const user = await absSignIn(fetch, server, kid.username, kid.password);
    expect(user).toMatchObject({ isAdmin: false, canDownload: true });
    source = new AudiobookshelfSource({
      sourceId: 'abs-dev',
      session: new AbsSession({
        fetch,
        url: server,
        refreshToken: user.refreshToken,
        onRefreshToken: async () => undefined,
      }),
      converter: new FfmpegConverter(
        ffmpegCandidates({ env: process.env, platform: process.platform }),
      ),
      tempRoot,
    });
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('lists only the books this kid may see, with covers and seekable previews', async () => {
    const books = await source.listAlbums();
    expect(books.map((b) => [b.name, b.albumArtist])).toEqual([
      ['Bear Builds a Boat', 'Tom Reed'],
      ['The Moon Garden', 'Ada Finch'],
    ]);
    for (const b of books) expect(await source.albumTracks(b.id)).toHaveLength(b.trackCount!);
    const cover = await source.fetchCover(books[0]!.id, books[0]!.imageTag, 300);
    expect(cover.headers.get('content-type')).toBe('image/jpeg');
    const [chapter] = await source.albumTracks(books[1]!.id);
    const part = await source.fetchPreview(chapter!.id, 'bytes=0-9');
    expect([part.status, (await part.arrayBuffer()).byteLength]).toEqual([206, 10]);
  });

  it('loads an .m4b as one MP3 per chapter, copies MP3 books, and takes them off again', async () => {
    const card = join(base, 'CARD');
    // The player makes this folder itself; ours must go in it, however it is spelled.
    mkdirSync(join(card, 'AUDIOBOOKS'), { recursive: true });
    const store = new CardStore(join(base, 'backups'), '0.0.1');
    const manifest = await store.claim(
      card,
      { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
      { profileId: 'p', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
      { source: 'folder', id: 'music', name: 'music' },
      { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    );
    const selections = (await source.listAlbums()).map((b) => ({
      source: 'audiobookshelf' as const,
      serverId: 'abs-dev',
      type: 'MusicAlbum' as const,
      id: b.id,
      name: b.name,
      addedAt: new Date().toISOString(),
    }));
    const deps = {
      // The kid's music is elsewhere: books come through the second source.
      source: { kind: 'folder', serverId: 'music' } as never,
      books: source,
      cards: store,
      mount: card,
      stagingRoot: join(base, 'staging'),
      preset: PRESETS['innioasis-y2']!,
      bitrate: 320_000,
      retryDelay: async () => {},
    };
    const first = await runSync({ ...manifest, selections }, deps);
    expect(first).toMatchObject({ status: 'done', added: 6, failed: [] });

    const moon = join(card, 'AUDIOBOOKS/Ada Finch/The Moon Garden');
    expect(readdirSync(moon).sort()).toEqual([
      '01 - The Gate.mp3',
      '02 - Night Flowers.mp3',
      '03 - Home Again.mp3',
      'folder.jpg',
    ]);
    const chapter = readFileSync(join(moon, '02 - Night Flowers.mp3'));
    expect(mp3Duration(chapter)).toBeCloseTo(8, 0);
    const tags = NodeID3.read(chapter);
    expect(tags).toMatchObject({
      title: 'Night Flowers',
      album: 'The Moon Garden',
      performerInfo: 'Ada Finch',
      genre: 'Audiobook',
      trackNumber: '2',
    });
    expect(tags.image).toBeTruthy();
    expect(readdirSync(join(card, 'AUDIOBOOKS/Tom Reed/Bear Builds a Boat'))).toHaveLength(4);
    expect(readdirSync(tempRoot)).toEqual([]); // the big originals are gone
    if (first.status === 'too-big') return;
    expect((await scanOtherStuff(card, first.manifest)).items).toEqual([]);

    const again = await runSync(first.manifest, deps);
    expect(again).toMatchObject({ status: 'done', added: 0, removed: 0 });
    const off = await runSync(
      {
        ...again.manifest,
        selections: again.manifest.selections.map((s) => ({ ...s, remove: true })),
      },
      deps,
    );
    expect(off).toMatchObject({ status: 'done', removed: 6 });
    expect(readdirSync(join(card, 'AUDIOBOOKS'))).toEqual([]); // the player's folder stays
  });
});
