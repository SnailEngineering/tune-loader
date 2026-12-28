import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { previewUrl } from '@shared/ipc';
import { song } from '../../../test/unit-helpers';
import { AppServices } from '../app/services';
import type { FetchLike } from '../net/fetch';
import { plaintextCipher, SecretStore } from '../storage/secretStore';
import { SettingsStore } from '../storage/settingsStore';
import { pathState, planAlbumPaths } from '../sync/paths';
import { PRESETS } from '../sync/presets';
import { decideOutput } from '../sync/transcode';
import { bookParts, parseBookId, toBook, toTracks, type AbsFile, type AbsItem } from './book';

const ID = 'dd8d59a2-283c-4aca-8776-45aaa2d46447';
const y2 = PRESETS['innioasis-y2']!;

function file(index: number, startOffset: number, duration: number, codec = 'mp3'): AbsFile {
  const ext = codec === 'mp3' ? '.mp3' : '.m4b';
  const metadata = { filename: `0${index} File${ext}`, ext, size: 1000 };
  return { index, ino: String(index), startOffset, duration, codec, metadata };
}
function book(tracks: AbsFile[], starts: number[], title = 'Moon'): AbsItem {
  const duration = tracks.reduce((n, t) => n + t.duration, 0);
  const chapters = starts.map((start, i) => ({
    start,
    end: starts[i + 1] ?? duration,
    title: `Ch ${i + 1}`,
  }));
  const metadata = { title, authors: [{ name: 'Ada' }], publishedYear: '2020' };
  return { id: ID, media: { metadata, duration, chapters, tracks } };
}
const cuts = (i: AbsItem) =>
  bookParts(i).map((p) => [p.title, p.cut && [p.cut.start, p.cut.end]] as const);

describe('bookParts', () => {
  it('cuts one big file at its chapters, covering all of it', () => {
    expect(cuts(book([file(1, 0, 600, 'aac')], [2, 200, 200.4, 450]))).toEqual([
      ['Ch 1', [0, 200]], // from the very start, even if the first mark is late
      ['Ch 2', [200, 450]], // the extra mark 0.4 s later is ignored
      ['Ch 4', [450, 600]],
    ]);
  });

  it('keeps MP3s that are already one file per chapter', () => {
    const parts = cuts(book([file(1, 0, 100), file(2, 100, 100)], [0, 100]));
    expect(parts).toEqual([
      ['Ch 1', undefined],
      ['Ch 2', undefined],
    ]);
    const unnamed = cuts(book([file(2, 100, 100), file(1, 0, 100)], []));
    expect(unnamed.map((p) => p[0])).toEqual(['01 File', '02 File']);
  });

  it('cuts several .m4b files using marks relative to each', () => {
    const files = [file(1, 0, 300, 'aac'), file(2, 300, 300, 'aac')];
    expect(cuts(book(files, [0, 150, 300, 500]))).toEqual([
      ['Ch 1', [0, 150]],
      ['Ch 2', [150, 300]],
      ['Ch 3', [0, 200]],
      ['Ch 4', [200, 300]],
    ]);
  });

  it('splits hours without chapters into about half-hour pieces', () => {
    const parts = bookParts(book([file(1, 0, 3 * 3600, 'aac')], []));
    expect(parts).toHaveLength(6);
    expect(parts[1]).toMatchObject({ title: 'Moon (2 of 6)', cut: { start: 1800, end: 3600 } });
  });
});

describe('book tracks', () => {
  const tracks = toTracks('abs-1', book([file(1, 0, 600, 'aac')], [0, 200]));

  it('have IDs the app accepts, and preview their own stretch', () => {
    expect(tracks[1]!.id).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    expect(parseBookId(tracks[1]!.id)).toEqual({ itemId: ID, part: 1 });
    expect(parseBookId(tracks[1]!.albumId)).toEqual({ itemId: ID, part: undefined });
    expect(parseBookId('abs-../../api/users')).toBeNull();
    expect(previewUrl(tracks[1]!)).toBe(`jfaudio://track/abs-${ID}-1#t=200,600`);
  });

  it('are counted from the list of books, or near enough to look again', () => {
    const count = (files: AbsFile[], starts: number[]) => {
      const item = book(files, starts);
      const media = { ...item.media, numTracks: files.length, numChapters: starts.length };
      return [toBook('abs-1', { ...item, media }).trackCount, bookParts(item).length];
    };
    expect(count([file(1, 0, 600, 'aac')], [0, 200, 400])).toEqual([3, 3]);
    expect(count([file(1, 0, 100), file(2, 100, 100)], [])).toEqual([2, 2]);
    expect(count([file(1, 0, 600)], [])).toEqual([1, 1]);
    const two = [file(1, 0, 300, 'aac'), file(2, 300, 300, 'aac')];
    expect(count(two, [0, 150, 300, 500])).toEqual([4, 4]);
    expect(count([file(1, 0, 3 * 3600, 'aac')], [])).toEqual([1, 6]);
  });

  it('say which stretch of the book they are', () => {
    const stamps = (starts: number[]) =>
      toTracks('abs-1', book([file(1, 0, 600, 'aac')], starts)).map((t) => t.stamp);
    expect(stamps([0, 200])).toEqual(['0-200', '200-600']);
    expect(stamps([0, 100, 200])).toEqual(['0-100', '100-200', '200-600']);
    const whole = toTracks('abs-1', book([file(1, 0, 100), file(2, 100, 50)], []));
    expect(whole.map((t) => t.stamp)).toEqual(['0-100', '100-150']);
  });

  it('are converted at 128 kbps at most, but whole MP3s are copied', () => {
    expect(decideOutput(tracks[0]!, y2, 320_000)).toMatchObject({
      transcode: true,
      bitrate: 128_000,
    });
    const [whole] = toTracks('abs-1', book([file(1, 0, 600)], []));
    expect(decideOutput(whole!, y2, 320_000).transcode).toBe(false);
  });

  it('go in the audiobook folder, named so players sort and separate them', () => {
    const paths = (item: AbsItem, card: string[] = [], root?: string) => {
      const list = toTracks('abs-1', item);
      const state = pathState('Music', [], card, root);
      return [...planAlbumPaths(list, () => 'mp3', y2, false, state).values()];
    };
    expect(paths(book([file(1, 0, 600, 'aac')], [0, 200]))).toEqual([
      'Audiobooks/Ada/Moon/01 - Ch 1.mp3',
      'Audiobooks/Ada/Moon/02 - Ch 2.mp3',
    ]);
    const many = Array.from({ length: 120 }, (_, i) => i * 5);
    expect(paths(book([file(1, 0, 600, 'aac')], many))[9]).toContain('/010 - ');
    // The Y2 would join a folder called "Part 1" to the author's folder.
    expect(paths(book([file(1, 0, 600)], [], 'Part 1'))[0]).toContain('/Ada/Ada - Part 1/');
    // Same name already there and not ours; the folder's own spelling is kept.
    const taken = ['AUDIOBOOKS/Ada/Moon/x.mp3'];
    expect(paths(book([file(1, 0, 600)], []), taken, 'AUDIOBOOKS')[0]).toContain(
      'AUDIOBOOKS/Ada/Moon (2)/',
    );
  });
});

describe('a kid with folder music and Audiobookshelf books', () => {
  let dir: string;
  let services: AppServices;
  let secrets: SecretStore;
  const abs = {
    down: false,
    refresh: 'refresh-0',
    access: '',
    refreshes: 0,
    downloads: true,
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetch: FetchLike = async (input, init) => {
    if (abs.down) throw new TypeError('fetch failed');
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.pathname === '/status') return json({ app: 'audiobookshelf', serverVersion: '3.0.1' });
    if (url.pathname === '/login') {
      const { password } = JSON.parse(String(init?.body)) as { password: string };
      if (password !== 'ok') return json({}, 401);
      abs.access = 'login-access';
      const permissions = { download: abs.downloads };
      const tokens = { accessToken: abs.access, refreshToken: abs.refresh };
      return json({ user: { id: 'u1', username: 'ava', type: 'user', permissions, ...tokens } });
    }
    if (url.pathname === '/auth/refresh') {
      if (headers.get('x-refresh-token') !== abs.refresh) return json({}, 401);
      abs.refreshes++;
      abs.refresh = `refresh-${abs.refreshes}`;
      abs.access = `access-${abs.refreshes}`;
      return json({ user: { accessToken: abs.access, refreshToken: abs.refresh } });
    }
    if (headers.get('authorization') !== `Bearer ${abs.access}`) return json({}, 401);
    if (url.pathname === '/api/libraries')
      return json({
        libraries: [
          { id: 'l', mediaType: 'book' },
          { id: 'p', mediaType: 'podcast' },
        ],
      });
    if (url.pathname === '/api/libraries/l/items') {
      const item = book([file(1, 0, 600)], []);
      const ebook = { ...item, id: 'e', media: { ...item.media, numTracks: 0 } };
      return json({ results: [{ ...item, media: { ...item.media, numTracks: 1 } }, ebook] });
    }
    if (url.pathname === `/api/items/${ID}`) return json(book([file(1, 0, 600)], []));
    return json({}, 404);
  };

  beforeEach(async () => {
    Object.assign(abs, { down: false, refresh: 'refresh-0', access: '', refreshes: 0 });
    abs.downloads = true;
    dir = await mkdtemp(join(tmpdir(), 'abs-'));
    song(join(dir, 'music'), 'Band/Sun/1.mp3');
    secrets = new SecretStore(join(dir, 'secrets.json'), plaintextCipher);
    services = new AppServices({
      settings: new SettingsStore(join(dir, 'settings.json')),
      secrets,
      fetch,
      cacheRoot: join(dir, 'cache'),
      playlistRoot: join(dir, 'playlists'),
      converter: { available: async () => true, toMp3: async () => Buffer.from('mp3') },
      encodeImage: () => null,
      deviceId: 'tl-test-device',
      deviceName: 'test',
      appVersion: '0.0.1',
    });
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  async function setUp() {
    const music = await services.connectSource({ kind: 'folder', path: join(dir, 'music') });
    const shelf = await services.connectSource({ kind: 'audiobookshelf', url: 'https://abs.home' });
    const { profile } = await services.addKid({
      name: 'Ava',
      avatar: 'fox',
      color: '#FF7A00',
      account: { kind: 'folder', sourceId: music.id, folders: [] },
    });
    const account = { sourceId: shelf.id, userName: 'ava', password: 'ok' };
    await services.setKidBooks(profile.id, account);
    await services.setActiveProfile(profile.id);
    return { music, shelf, profile, account };
  }
  const names = (v: { albums: { name: string }[] }) => v.albums.map((a) => a.name);

  it('sees both, and searches both', async () => {
    const { profile } = await setUp();
    const library = await services.refreshLibrary();
    expect(names(library)).toEqual(['Sun', 'Moon']); // no e-books
    expect(library.booksProblem).toBeUndefined();
    expect(names(await services.search('moon'))).toEqual(['Moon']);
    const { tracks } = await services.albumTracks(library.albums[1]!.id);
    expect(tracks).toMatchObject([{ name: 'Moon', book: true }]);
    expect(services.state().profiles[0]!.books).toMatchObject({ signedIn: true });
    expect(JSON.stringify(services.state())).not.toContain('refresh-');
    await services.setKidBooks(profile.id, null);
    expect(names(await services.refreshLibrary())).toEqual(['Sun']);
  });

  it('renews its sign-in once at a time and remembers the new token', async () => {
    const { profile } = await setUp();
    await Promise.all([services.refreshLibrary(), services.search('moon')]);
    expect(abs.refreshes).toBe(1);
    expect(secrets.get(`audiobookshelf-token:${profile.id}`)).toBe('refresh-1');
    abs.access = 'expired-now';
    expect((await services.refreshLibrary()).booksProblem).toBeUndefined();
    expect(abs.refreshes).toBe(2);
  });

  it('keeps the music when the books are offline or signed out', async () => {
    await setUp();
    await services.refreshLibrary();
    abs.down = true;
    const offline = await services.refreshLibrary();
    expect(offline).toMatchObject({ offline: false, booksProblem: 'offline' });
    expect(names(offline)).toEqual(['Sun', 'Moon']);
    expect(names(await services.search('sun'))).toEqual(['Sun']);
    Object.assign(abs, { down: false, refresh: 'revoked', access: 'other' });
    expect((await services.refreshLibrary()).booksProblem).toBe('signed-out');
  });

  it('explains wrong passwords and missing permissions, and protects a source in use', async () => {
    const { profile, account, shelf } = await setUp();
    await expect(
      services.setKidBooks(profile.id, { ...account, password: 'no' }),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    abs.downloads = false;
    const { warnings } = await services.setKidBooks(profile.id, account);
    expect(warnings).toEqual([{ code: 'no-download' }]);
    await expect(services.removeSource(shelf.id)).rejects.toMatchObject({
      appError: { code: 'source-in-use' },
    });
    await services.removeKid(profile.id);
    expect(secrets.get(`audiobookshelf-token:${profile.id}`)).toBeNull();
    await services.removeSource(shelf.id);
  });
});
