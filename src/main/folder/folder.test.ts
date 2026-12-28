import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import NodeID3 from 'node-id3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardManifest } from '@shared/schemas/manifest';
import { copyFixture, COVER, song } from '../../../test/unit-helpers';
import { CardStore } from '../cards/cardStore';
import { scanOtherStuff } from '../cards/otherStuff';
import { FfmpegConverter, ffmpegCandidates, type AudioConverter } from '../convert/ffmpeg';
import type { VolumeInfo } from '../devices/types';
import { CoverFinder } from '../library/coverFinder';
import { runSync } from '../sync/engine';
import { mp3Duration } from '../sync/mp3';
import { PRESETS } from '../sync/presets';
import { checkFolder, FolderIndex } from './index';
import { PlaylistStore } from './playlists';
import { FolderSource } from './source';
import { fromPath } from './tags';

let base: string;
let root: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'folder-'));
  root = join(base, 'music');
  mkdirSync(root);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const fakeConverter: AudioConverter = {
  available: async () => true,
  toMp3: async () =>
    readFileSync(join(import.meta.dirname, '../../../test/fixtures/music/tone.mp3')),
};

function open(folders: string[] = [], over: { covers?: CoverFinder; index?: FolderIndex } = {}) {
  const index = over.index ?? new FolderIndex(root, join(base, 'index.json'));
  return new FolderSource({
    sourceId: 'folder-1',
    index,
    folders,
    playlists: new PlaylistStore(join(base, 'playlists.json')),
    converter: fakeConverter,
    encodeImage: (b) => b,
    covers: over.covers,
  });
}

/** Two tagged albums, a two-disc set, a compilation and an untagged album. */
function library() {
  const sun = { album: 'Sunshine', artist: 'Band', performerInfo: 'Band', year: '2019' };
  song(root, 'Kids/Band/Sunshine/b.mp3', { ...sun, title: 'One', trackNumber: '1/2' });
  song(root, 'Kids/Band/Sunshine/a.mp3', { ...sun, title: 'Two', trackNumber: '2/2' });
  writeFileSync(join(root, 'Kids/Band/Sunshine/cover.jpg'), COVER);
  song(root, 'Kids/Band/Big Set/CD1/01 - Start.mp3');
  song(root, 'Kids/Band/Big Set/CD2/01 - End.mp3');
  song(root, 'Kids/Mix/1.mp3', { album: 'Mix', artist: 'Zed', title: 'Z', trackNumber: '1' });
  song(root, 'Kids/Mix/2.mp3', { album: 'Mix', artist: 'Yan', title: 'Y', trackNumber: '2' });
  song(root, 'Grown/The Ñandús/Café (2001)/03. Olé.mp3');
}

describe('PlaylistStore', () => {
  it('keeps a file it cannot read before starting a new one', async () => {
    const path = join(base, 'playlists.json');
    writeFileSync(path, 'precious');
    const log = vi.fn();
    const store = new PlaylistStore(path, log);
    expect(await store.list()).toEqual([]);
    expect(await store.list()).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    // An edit to one that can't be found leaves everything as it was.
    await expect(store.remove('pl-1')).rejects.toThrow('No such playlist');
    expect(readFileSync(path, 'utf8')).toBe('precious');
    await store.create('Mine', ['a']);
    expect((await store.list()).map((p) => p.name)).toEqual(['Mine']);
    const kept = readdirSync(base).find((n) => n.startsWith('playlists.unreadable-'))!;
    expect(readFileSync(join(base, kept), 'utf8')).toBe('precious');
  });
});

describe('PlaylistStore, when the disk fails for a moment', () => {
  // Root may read anything, and Windows has no such permissions.
  const canLock = process.platform !== 'win32' && process.getuid?.() !== 0;
  it.runIf(canLock)('never starts a new list over one that is fine', async () => {
    const path = join(base, 'playlists.json');
    const old = new PlaylistStore(path);
    await old.create('One', ['a']);
    await old.create('Two', ['a']);
    const lock = (mode: number) => [path, `${path}.bak`].forEach((p) => chmodSync(p, mode));
    lock(0o000);
    // It can be read again right after the list was found unreadable.
    const store = new PlaylistStore(path, () => lock(0o600));
    await expect(store.create('Three', ['a'])).rejects.toThrow('EACCES');
    lock(0o600);
    await store.create('Three', ['a']);
    expect((await store.list()).map((p) => p.name)).toEqual(['One', 'Two', 'Three']);
  });
});

describe('fromPath', () => {
  it.each([
    ['A/B (1999)/03 - Song.mp3', { artist: 'A', album: 'B', year: 1999, trackNumber: 3 }],
    ['A/B/2-04 Song.mp3', { album: 'B', discNumber: 2, trackNumber: 4, title: 'Song' }],
    ['A/B/Disc 2/01.Song.mp3', { albumDir: 'A/B', discNumber: 2, title: 'Song' }],
    ['A/B/1999.mp3', { title: '1999', trackNumber: undefined }],
    ['Song.mp3', { albumDir: '', title: 'Song', album: undefined, artist: undefined }],
  ])('%s', (rel, want) => expect(fromPath(rel)).toMatchObject(want));
});

describe('FolderSource library', () => {
  it('groups songs into albums from tags, folders and disc folders', async () => {
    library();
    const s = open();
    const albums = await s.listAlbums();
    expect(albums.map((a) => [a.name, a.albumArtist, a.trackCount, a.year])).toEqual([
      ['Big Set', 'Band', 2, undefined],
      ['Café', 'The Ñandús', 1, 2001],
      ['Mix', 'Various Artists', 2, undefined],
      ['Sunshine', 'Band', 2, 2019],
    ]);
    const tracks = async (name: string) =>
      (await s.albumTracks(albums.find((a) => a.name === name)!.id)).map((t) => t.name);
    expect(await tracks('Sunshine')).toEqual(['One', 'Two']); // by track number, not file name
    expect(await tracks('Big Set')).toEqual(['Start', 'End']);
    expect((await s.listArtists()).map((a) => a.name)).toEqual([
      'Band',
      'The Ñandús',
      'Various Artists',
    ]);
    const found = await s.search('NANDU');
    expect(found.artists.map((a) => a.name)).toEqual(['The Ñandús']);
    expect(found.albums.map((a) => a.name)).toEqual(['Café']);
    const [t] = await s.albumTracks(albums.at(-1)!.id);
    expect(t!.file).toMatchObject({ container: 'mp3', codec: 'mp3', channels: 1 });
    expect(Math.abs(t!.durationMs - 3000)).toBeLessThan(150);
  });

  it('shows a kid only their folders, in lists, search, playlists and by ID', async () => {
    library();
    writeFileSync(
      join(root, 'Kids/all.m3u'),
      'Mix/1.mp3\n../Grown/The Ñandús/Café (2001)/03. Olé.mp3',
    );
    const everything = open();
    const secret = (await everything.listAlbums()).find((a) => a.name === 'Café')!;
    const [song] = await everything.albumTracks(secret.id);
    const kid = open(['Kids']);
    expect((await kid.listAlbums()).map((a) => a.name)).not.toContain('Café');
    expect((await kid.search('cafe')).albums).toEqual([]);
    await expect(kid.albumTracks(secret.id)).rejects.toMatchObject({ code: 'not-found' });
    await expect(kid.fetchPreview(song!.id)).rejects.toMatchObject({ code: 'not-found' });
    const [list] = await kid.listPlaylists();
    expect(list).toMatchObject({ name: 'all', trackCount: 1, readOnly: true });
  });

  it('a second kid scan keeps the first kid’s part of the shared index', async () => {
    library();
    const index = new FolderIndex(root, join(base, 'index.json'));
    const kids = open(['Kids'], { index });
    const grown = open(['Grown'], { index });
    expect(await kids.listAlbums()).toHaveLength(3);
    expect(await grown.listAlbums()).toHaveLength(1);
    expect((await kids.search('sunshine')).albums).toHaveLength(1);
  });

  it('rescans read only new and changed files, and survive a restart', async () => {
    library();
    const lines: string[] = [];
    const again = () =>
      open([], {
        index: new FolderIndex(root, join(base, 'index.json'), (_l, m) => lines.push(m)),
      });
    await again().listAlbums();
    song(root, 'Kids/Band/Sunshine/c.mp3', {
      album: 'Sunshine',
      performerInfo: 'Band',
      title: '3',
    });
    const albums = await again().listAlbums();
    expect(lines).toEqual(['folder scan: 7 songs, 7 read', 'folder scan: 8 songs, 1 read']);
    expect(albums.find((a) => a.name === 'Sunshine')!.trackCount).toBe(3);
  });

  it('a rescan that finds nothing new writes nothing', async () => {
    library();
    const file = join(base, 'index.json');
    const index = new FolderIndex(root, file);
    await index.scan([]);
    const { version } = index;
    const { ino } = statSync(file);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    await index.scan([]);
    expect([index.version, statSync(file).ino]).toEqual([version, ino]);
    now.mockReturnValue(Date.now() + 20_000);
    rmSync(join(root, 'Kids/Mix/2.mp3'));
    await index.scan([]);
    expect(index.version).toBe(version + 1);
    vi.restoreAllMocks();
  });

  it('a missing drive or an empty mount point is offline, never an empty library', async () => {
    library();
    const s = open();
    const [album] = await s.listAlbums();
    const reopened = () => open();
    renameSync(root, `${root}-away`);
    await expect(reopened().listAlbums()).rejects.toMatchObject({ code: 'unreachable' });
    await expect(s.albumTracks(album!.id)).rejects.toMatchObject({ code: 'unreachable' });
    mkdirSync(root); // Linux leaves the empty mount point behind
    await expect(reopened().listAlbums()).rejects.toMatchObject({ code: 'unreachable' });
    await expect(s.albumTracks(album!.id)).rejects.toMatchObject({ code: 'unreachable' });
    rmSync(root, { recursive: true });
    renameSync(`${root}-away`, root);
    expect(await reopened().listAlbums()).toHaveLength(4);
  });

  it('never changes the music folder', async () => {
    library();
    const snapshot = () =>
      readdirSync(root, { recursive: true })
        .map(String)
        .sort()
        .map((f) => `${f} ${statSync(join(root, f)).mtimeMs}`);
    const before = snapshot();
    const s = open();
    const [album] = await s.listAlbums();
    const id = await s.createPlaylist('Mine', [(await s.albumTracks(album!.id))[0]!.id]);
    await s.deletePlaylist(id);
    expect(snapshot()).toEqual(before);
  });
});

describe('covers', () => {
  it('uses the cover file, then embedded art, then the Cover Art Archive by ID', async () => {
    library();
    const image = { mime: 'image/jpeg', type: { id: 3 }, description: '', imageBuffer: COVER };
    song(root, 'E/Embedded/1.mp3', { album: 'Embedded', artist: 'E', image });
    const mbid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    song(root, 'O/Online/1.mp3', {
      album: 'Online',
      artist: 'O',
      userDefinedText: [{ description: 'MusicBrainz Album Id', value: mbid }],
    });
    const fetched = vi.fn(async (_url: unknown) => new Response(new Uint8Array(COVER)));
    const covers = new CoverFinder(fetched as unknown as typeof fetch, (b) => b);
    const s = open([], { covers });
    const albums = await s.listAlbums();
    const cover = async (name: string) => {
      const a = albums.find((x) => x.name === name)!;
      const res = await s.fetchCover(a.id, a.imageTag, 300);
      return Buffer.from(await res.arrayBuffer());
    };
    expect(await cover('Sunshine')).toEqual(COVER);
    expect(await cover('Embedded')).toEqual(COVER);
    expect(fetched).not.toHaveBeenCalled();
    expect(await cover('Online')).toEqual(COVER);
    expect(fetched.mock.calls.map((c) => String(c[0]))).toEqual([
      `https://coverartarchive.org/release/${mbid}/front-500`,
    ]);
    expect(albums.find((a) => a.name === 'Mix')!.imageTag).toBeUndefined();
    await expect(cover('Mix')).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('playlists', () => {
  it('kids can make, change and delete their own; .m3u files are read-only', async () => {
    library();
    writeFileSync(
      join(root, 'Kids/car.m3u8'),
      '#EXTM3U\r\nBand\\Sunshine\\a.mp3\r\n/etc/passwd\r\n',
    );
    const s = open();
    const album = (await s.listAlbums()).find((a) => a.name === 'Sunshine')!;
    const [one, two] = (await s.albumTracks(album.id)).map((t) => t.id);
    const names = async (id: string) => (await s.playlistEntries(id)).map((e) => e.track.name);

    const id = await s.createPlaylist('Mine', [one!]);
    expect(await s.addToPlaylist(id, [one!, two!])).toEqual([two]);
    await s.movePlaylistEntry(id, two!, 0);
    expect(await names(id)).toEqual(['Two', 'One']);
    await s.movePlaylistEntry(id, two!, 1);
    expect(await names(id)).toEqual(['One', 'Two']);
    await s.removeFromPlaylist(id, [one!]);
    await s.renamePlaylist(id, 'Ours');
    const lists = await open().listPlaylists();
    expect(lists.map((p) => [p.name, p.trackCount, p.readOnly])).toEqual([
      ['Ours', 1, undefined],
      ['car', 1, true],
    ]);
    const file = lists[1]!.id;
    expect(await names(file)).toEqual(['Two']);
    await expect(s.addToPlaylist(file, [one!])).rejects.toMatchObject({ code: 'read-only' });
    await expect(s.deletePlaylist(file)).rejects.toMatchObject({ code: 'read-only' });
    await s.deletePlaylist(id);
    await expect(s.playlistEntries(id)).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('fetchPreview', () => {
  it('serves whole files and ranges', async () => {
    library();
    const s = open();
    const album = (await s.listAlbums()).find((a) => a.name === 'Mix')!;
    const [t] = await s.albumTracks(album.id);
    const whole = readFileSync(join(root, 'Kids/Mix/1.mp3'));
    const get = async (range?: string) => {
      const res = await s.fetchPreview(t!.id, range);
      return { res, body: Buffer.from(await res.arrayBuffer()) };
    };
    const all = await get();
    expect(all.res.status).toBe(200);
    expect(all.body).toEqual(whole);
    const part = await get('bytes=10-19');
    expect(part.res.status).toBe(206);
    expect(part.res.headers.get('content-range')).toBe(`bytes 10-19/${whole.length}`);
    expect(part.body).toEqual(whole.subarray(10, 20));
    expect((await get('bytes=-5')).body).toEqual(whole.subarray(-5));
    expect((await get(`bytes=${whole.length}-`)).res.status).toBe(416);
  });
});

describe('checkFolder', () => {
  it('accepts folders and explains everything else', async () => {
    mkdirSync(join(base, 'card/.offline-syncer'), { recursive: true });
    expect(await checkFolder(`${root}/`, '/home/x')).toBe(root);
    expect(await checkFolder('~/music', base)).toBe(root);
    const code = (p: string) => checkFolder(p, base).catch((e: { code: string }) => e.code);
    expect(await code('smb://nas/music')).toBe('network-address');
    expect(await code('music')).toBe('invalid-input');
    expect(await code(join(base, 'nope'))).toBe('folder-missing');
    expect(await code(join(base, 'card'))).toBe('folder-is-card');
  });
});

describe('loading a card from a folder', () => {
  const card = () => join(base, 'CARD');
  let store: CardStore;
  let manifest: CardManifest;
  const y2 = PRESETS['innioasis-y2']!;
  const pick = (id: string, name: string, type: 'MusicAlbum' | 'Playlist' = 'MusicAlbum') => ({
    source: 'folder' as const,
    serverId: 'folder-1',
    type,
    id,
    name,
    addedAt: '2026-12-23T00:00:00Z',
  });
  const run = (source: FolderSource) =>
    runSync(manifest, {
      source,
      cards: store,
      mount: card(),
      stagingRoot: join(base, 'staging'),
      preset: y2,
      bitrate: 320_000,
      retryDelay: async () => {},
    });

  beforeEach(async () => {
    mkdirSync(card());
    store = new CardStore(join(base, 'backups'), '0.0.1');
    manifest = await store.claim(
      card(),
      { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
      { profileId: 'p', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
      { source: 'folder', id: 'folder-1', name: 'music' },
      { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    );
  });

  it('writes tagged songs, folder.jpg and playlists, then takes them all off again', async () => {
    library();
    const s = open();
    const album = (await s.listAlbums()).find((a) => a.name === 'Sunshine')!;
    const ids = (await s.albumTracks(album.id)).map((t) => t.id);
    const list = await s.createPlaylist('Mine', [ids[1]!]);
    manifest = await store.save(card(), {
      ...manifest,
      selections: [pick(album.id, 'Sunshine'), pick(list, 'Mine', 'Playlist')],
    });
    const first = await run(s);
    expect(first).toMatchObject({ status: 'done', added: 2, failed: [] });
    const dir = join(card(), 'Music/Band/Sunshine (2019)');
    expect(readdirSync(dir).sort()).toEqual(['01 - One.mp3', '02 - Two.mp3', 'folder.jpg']);
    expect(readFileSync(join(dir, 'folder.jpg'))).toEqual(COVER);
    const tags = NodeID3.read(join(dir, '01 - One.mp3'));
    expect(tags).toMatchObject({ title: 'One', album: 'Sunshine', performerInfo: 'Band' });
    expect((tags.image as { imageBuffer: Buffer }).imageBuffer).toEqual(COVER);
    expect(readFileSync(join(card(), 'Playlists/Mine.m3u'), 'utf8')).toContain(
      '../Music/Band/Sunshine (2019)/02 - Two.mp3',
    );

    manifest = first.manifest;
    expect((await scanOtherStuff(card(), manifest)).items).toEqual([]); // folder.jpg is ours
    const second = await run(s);
    expect(second).toMatchObject({ status: 'done', added: 0, removed: 0 });

    manifest = {
      ...second.manifest,
      selections: second.manifest.selections.map((x) => ({ ...x, remove: true })),
    };
    const third = await run(s);
    expect(third).toMatchObject({ status: 'done', removed: 2 });
    expect(existsSync(dir)).toBe(false);
    expect(third.manifest).toMatchObject({ files: [], artwork: [], selections: [] });
  });

  it('leaves a folder.jpg someone replaced alone, even when the album comes off', async () => {
    library();
    const s = open();
    const album = (await s.listAlbums()).find((a) => a.name === 'Sunshine')!;
    manifest = { ...manifest, selections: [pick(album.id, 'Sunshine')] };
    manifest = (await run(s)).manifest;
    const theirs = join(card(), 'Music/Band/Sunshine (2019)/folder.jpg');
    writeFileSync(theirs, 'theirs');
    manifest = (await run(s)).manifest;
    expect(manifest.artwork).toEqual([]);
    manifest = {
      ...manifest,
      selections: manifest.selections.map((x) => ({ ...x, remove: true })),
    };
    await run(s);
    expect(readdirSync(join(theirs, '..'))).toEqual(['folder.jpg']);
    expect(readFileSync(theirs, 'utf8')).toBe('theirs');
  });

  it('keeps the card as it is when the drive is unplugged', async () => {
    library();
    const s = open();
    const album = (await s.listAlbums()).find((a) => a.name === 'Sunshine')!;
    manifest = { ...manifest, selections: [pick(album.id, 'Sunshine')] };
    manifest = (await run(s)).manifest;
    renameSync(root, `${root}-away`);
    // With nothing waiting there is nothing to ask for; a song gone from the card is waiting.
    expect(await run(s)).toMatchObject({ status: 'done', added: 0, removed: 0 });
    expect(readdirSync(join(card(), 'Music/Band/Sunshine (2019)'))).toHaveLength(3);
    const [first] = manifest.files;
    rmSync(join(card(), first!.path));
    expect(await run(s)).toMatchObject({ status: 'server-lost', error: { code: 'unreachable' } });
  });
});

const converter = new FfmpegConverter(
  ffmpegCandidates({ env: process.env, platform: process.platform }),
);
describe.skipIf(!(await converter.available()))('FfmpegConverter', () => {
  it('turns FLAC into an MP3 of the same length, and reports bad files', async () => {
    copyFixture('tone.flac', root, "it's [odd] name.flac");
    const mp3 = await converter.toMp3(join(root, "it's [odd] name.flac"), { bitrate: 320_000 });
    expect(mp3Duration(mp3)).toBeCloseTo(3, 0);
    expect(mp3.length).toBeGreaterThan(100_000); // 320 kbps, not less
    writeFileSync(join(root, 'bad.flac'), 'not audio');
    await expect(converter.toMp3(join(root, 'bad.flac'), {})).rejects.toMatchObject({
      code: 'convert-failed',
    });
  });

  it('says so when ffmpeg is missing', async () => {
    const none = new FfmpegConverter([join(base, 'nope')]);
    expect(await none.available()).toBe(false);
    await expect(none.toMp3('/x', {})).rejects.toMatchObject({ code: 'no-converter' });
  });
});

describe('a kid whose folders are cut down', () => {
  const y2 = PRESETS['innioasis-y2']!;
  it('keeps every song on the card, playlists included', async () => {
    library();
    const card = join(base, 'CARD');
    mkdirSync(card);
    const store = new CardStore(join(base, 'backups'), '0.0.1');
    const claimed = await store.claim(
      card,
      { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
      { profileId: 'p', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
      { source: 'folder', id: 'folder-1', name: 'music' },
      { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    );
    const everything = open();
    const tracks = [...(await everything.search('o')).tracks];
    const ole = tracks.find((t) => t.name === 'Olé')!.id;
    const one = tracks.find((t) => t.name === 'One')!.id;
    const two = (await everything.search('two')).tracks[0]!.id;
    const list = await everything.createPlaylist('Mine', [one, ole, two]);
    let manifest = await store.save(card, {
      ...claimed,
      selections: [
        {
          source: 'folder',
          serverId: 'folder-1',
          type: 'Playlist',
          id: list,
          name: 'Mine',
          addedAt: '2026-12-23T00:00:00Z',
        },
      ],
    });
    const load = async (source: FolderSource) => {
      const result = await runSync((await store.read(card))!.manifest, {
        source,
        cards: store,
        mount: card,
        stagingRoot: join(base, 'staging'),
        preset: y2,
        bitrate: 320_000,
        retryDelay: async () => {},
      });
      if (result.status !== 'too-big') manifest = result.manifest;
      return result;
    };
    await load(everything);
    const files = () => manifest.files.map((f) => f.path).sort();
    const before = files();
    const m3u = readFileSync(join(card, 'Playlists/Mine.m3u'), 'utf8');
    expect(before).toHaveLength(3);

    const kids = open(['Kids']);
    expect(await load(kids)).toMatchObject({ status: 'done', removed: 0, added: 0 });
    expect(files()).toEqual(before);
    for (const f of before) expect(existsSync(join(card, f))).toBe(true);
    expect(readFileSync(join(card, 'Playlists/Mine.m3u'), 'utf8')).toBe(m3u);

    // A song the kid can see and takes out of the playlist still comes off.
    await kids.removeFromPlaylist(list, [two]);
    expect(await load(kids)).toMatchObject({ status: 'done', removed: 1 });
    const left = readFileSync(join(card, 'Playlists/Mine.m3u'), 'utf8');
    expect(left).toContain('Olé');
    expect(left).not.toContain('a.mp3');
    expect(left).not.toContain(' - Two');
    expect(files()).toHaveLength(2);
  });

  it('still takes off a song that has really gone from the folder', async () => {
    library();
    const s = open(['Kids']);
    const everything = open();
    const ids = (await everything.search('o')).tracks.map((t) => t.id);
    const list = await s.createPlaylist('Mine', ids);
    const hidden = await s.hiddenInPlaylist(list);
    expect(hidden.length).toBeGreaterThan(0);
    rmSync(join(root, 'Grown'), { recursive: true });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    expect(await open(['Kids']).hiddenInPlaylist(list)).toEqual([]);
    vi.restoreAllMocks();
  });
});
