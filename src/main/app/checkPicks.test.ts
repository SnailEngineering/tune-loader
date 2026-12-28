import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncEvent } from '@shared/ipc';
import type { CardManifest } from '@shared/schemas/manifest';
import { song } from '../../../test/unit-helpers';
import { partId } from '../audiobookshelf/book';
import { CardStore } from '../cards/cardStore';
import { FfmpegConverter } from '../convert/ffmpeg';
import { FakeDeviceProvider } from '../devices/adapters/fake';
import { MusicDrives, musicDriveSettings } from '../devices/musicDrives';
import { DeviceWatcher } from '../devices/watcher';
import { NetError } from '../net/errors';
import { SecretStore, plaintextCipher } from '../storage/secretStore';
import { SettingsStore } from '../storage/settingsStore';
import { ParentLockedError } from './parentLock';
import { AppServices, toAppError } from './services';
import { SyncController } from './syncController';

/** Picks catching up with what their source holds now, through the whole app. */

let base: string;
let card: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'check-picks-')));
  card = join(base, 'card');
  mkdirSync(card);
  addSong(1);
  addSong(2);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true, maxRetries: 3 });
});

const list = () => join(card, '.offline-syncer/manifest.json');
const addSong = (n: number) =>
  song(base, `music/Band/Alb/0${n}.mp3`, {
    title: `Song ${n}`,
    album: 'Alb',
    artist: 'Band',
    trackNumber: String(n),
  });

async function make() {
  const settings = new SettingsStore(join(base, 'settings.json'));
  await settings.load();
  const secrets = new SecretStore(join(base, 'secrets.json'), plaintextCipher);
  await secrets.load();
  const cards = new CardStore(join(base, 'backups'), '0.0.1');
  const provider = new FakeDeviceProvider([card]);
  const music = new MusicDrives(musicDriveSettings(settings));
  // eslint-disable-next-line prefer-const -- assigned after the watcher, which needs it
  let services: AppServices;
  const watcher = new DeviceWatcher({
    provider,
    safety: async (volumes) => ({
      maxEligibleBytes: 256e9,
      trustedVolumeIds: [],
      appPaths: [],
      allowVirtual: false,
      holdsMusic: await music.check(volumes),
    }),
    inspect: (mount) => cards.inspect(mount),
    matchProfile: (owner) => services.matchProfile(owner),
    onChange: (list) => services.onCardsChanged(list),
  });
  let finished = () => {};
  const sync = new SyncController({
    cards,
    stagingRoot: join(base, 'staging'),
    push: (e: SyncEvent) => e.type === 'finished' && finished(),
    log: () => undefined,
    player: () => ({ preset: 'innioasis-y2', bitrate: 320_000 }),
    toError: toAppError,
  });
  services = new AppServices({
    settings,
    secrets,
    fetch,
    cacheRoot: join(base, 'cache'),
    playlistRoot: join(base, 'playlists'),
    converter: new FfmpegConverter([]),
    encodeImage: () => null,
    deviceId: 'tl-unit-test',
    deviceName: 'unit',
    appVersion: '0.0.1',
    devices: { watcher, provider, cards, music },
    sync,
  });
  const source = await services.connectSource({ kind: 'folder', path: join(base, 'music') });
  const kid = await services.addKid({
    name: 'Ava',
    avatar: 'fox',
    color: '#FF7A00',
    account: { kind: 'folder', sourceId: source.id, folders: [] },
  });
  await watcher.poll();
  await services.claimCard(services.cards()[0]!.volumeId, kid.profile.id);
  const library = await services.refreshLibrary();
  const album = library.albums[0]!;
  /** Start a load; `done` resolves when it has ended. */
  const begin = async () => {
    const done = new Promise<void>((r) => (finished = r));
    await services.startSync();
    return { done };
  };
  const load = async () => (await begin()).done;
  const picks = async () =>
    (await services.cardContents()).selections.map((s) => [s.name, s.pending, s.songs]);
  const check = async () => {
    // The folder is only read again after a few seconds.
    const later = Date.now() + 10_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await services.refreshLibrary();
    return services.checkPicks();
  };
  const putAlbum = () =>
    services.setSelection({ type: 'MusicAlbum', id: album.id, name: album.name, on: true });
  const list = join(card, '.offline-syncer/manifest.json');
  /** As an older version would leave the card. */
  const forget = () => {
    const old = JSON.parse(readFileSync(list, 'utf8')) as { selections: object[] };
    old.selections = old.selections.map((s) => ({
      ...s,
      content: undefined,
      loaded: undefined,
      failedSongs: undefined,
    }));
    for (const file of [list, `${list}.bak`]) writeFileSync(file, JSON.stringify(old));
  };
  /** The kid moves to other music, or back. */
  const moveKid = (sourceId: string) =>
    settings.update((s) => {
      const account = s.profiles[0]!.account!;
      s.profiles[0]!.account = { ...account, sourceId };
    });
  return {
    services,
    secrets,
    watcher,
    album,
    begin,
    load,
    picks,
    check,
    putAlbum,
    forget,
    moveKid,
    source,
  };
}

describe('checking picks against their source', () => {
  it('finds a song added to a loaded album', async () => {
    const m = await make();
    await m.putAlbum();
    await m.load();
    expect(await m.picks()).toEqual([['Alb', null, 2]]);
    addSong(3);
    await m.check();
    expect(await m.picks()).toEqual([['Alb', 'update', 3]]);
    await m.load();
    expect(await m.picks()).toEqual([['Alb', null, 3]]);
  });

  it('sees an edit made to a playlist on the card', async () => {
    const m = await make();
    const tracks = await m.services.albumTracks(m.album.id);
    const ids = tracks.tracks.map((t) => t.id);
    const made = await m.services.editPlaylist({
      op: 'create',
      name: 'Mix',
      trackIds: [ids[0]!],
    });
    const id = made.playlistId;
    await m.services.setSelection({ type: 'Playlist', id, name: 'Mix', on: true });
    await m.load();
    await m.services.editPlaylist({ op: 'add', playlistId: id, trackIds: [ids[1]!] });
    await m.services.editPlaylist({ op: 'rename', playlistId: id, name: 'Road' });
    expect(await m.picks()).toEqual([['Road', 'update', 2]]);
    await m.load();
    expect(await m.picks()).toEqual([['Road', null, 2]]);
  });

  it('never goes by a saved copy of a playlist, in checks or loads', async () => {
    const m = await make();
    const { tracks } = await m.services.albumTracks(m.album.id);
    const made = await m.services.editPlaylist({
      op: 'create',
      name: 'Mix',
      trackIds: tracks.map((t) => t.id),
    });
    const id = made.playlistId;
    await m.services.setSelection({ type: 'Playlist', id, name: 'Mix', on: true });
    await m.load();
    const before = readFileSync(list(), 'utf8');
    // An old copy with a song less, and the source away.
    const { cache, source } = m.services.activeSession();
    await cache.savePlaylist(id, made.entries!.slice(1));
    const gone = () => Promise.reject(new NetError('unreachable', 'away'));
    vi.spyOn(source, 'playlistEntries').mockImplementation(gone);
    vi.spyOn(source, 'albumTracks').mockImplementation(gone);
    expect(await m.services.playlistEntries(id)).toMatchObject({ fromCache: true });
    expect((await m.services.playlistEntries(id)).entries).toHaveLength(1);
    await m.services.checkPicks();
    expect(await m.picks()).toEqual([['Mix', null, 2]]);
    await m.load();
    const now = JSON.parse(readFileSync(list(), 'utf8')) as CardManifest;
    expect(now.files).toEqual((JSON.parse(before) as CardManifest).files);
  });

  it('works out a card an older version rewrote, without loading anything again', async () => {
    const m = await make();
    await m.putAlbum();
    await m.load();
    m.forget();
    expect(await m.picks()).toEqual([['Alb', null, undefined]]);
    expect((await m.check())!.pendingChanges).toBe(0);
    expect(await m.picks()).toEqual([['Alb', null, 2]]);
  });

  it('says nothing when the card is pulled while the source is asked', async () => {
    const m = await make();
    await m.putAlbum();
    await m.load();
    m.forget();
    const session = m.services.activeSession();
    const tracks = session.source.albumTracks.bind(session.source);
    vi.spyOn(session.source, 'albumTracks').mockImplementation(async (id) => {
      rmSync(card, { recursive: true });
      return tracks(id);
    });
    await expect(m.services.checkPicks()).resolves.toBeNull();
  });
});

describe('a pick from music the kid no longer uses', () => {
  it('does not ask for a load, until the kid takes it off or goes back', async () => {
    const m = await make();
    await m.putAlbum();
    const view = async () => {
      const { selections, pendingChanges, pendingAddBytes } = await m.services.cardContents();
      const [s] = selections;
      return [s!.pending, s!.unused ?? false, pendingChanges, pendingAddBytes > 0];
    };
    expect(await view()).toEqual(['add', false, 1, true]);
    song(base, 'other/x.mp3', { title: 'X' });
    const other = await m.services.connectSource({ kind: 'folder', path: join(base, 'other') });
    const list = () => readFileSync(join(card, '.offline-syncer/manifest.json'), 'utf8');
    const before = list();
    await m.moveKid(other.id);
    expect(await view()).toEqual([null, true, 0, false]);
    expect(list()).toBe(before);
    await m.moveKid(m.source.id);
    expect(await view()).toEqual(['add', false, 1, true]);
    await m.load();
    await m.moveKid(other.id);
    const [s] = (await m.services.cardContents()).selections;
    await m.services.setSelection({ type: 'MusicAlbum', id: s!.id, name: s!.name, on: false });
    expect(await view()).toEqual(['remove', true, 1, false]);
  });
});

describe('removing a kid', () => {
  it('forgets a sign-in even if it cannot be read just now', async () => {
    const m = await make();
    const [kid] = m.services.state().profiles;
    await m.secrets.set(`jellyfin-token:${kid!.id}`, 'token');
    vi.spyOn(m.secrets, 'get').mockReturnValue(null);
    await m.services.removeKid(kid!.id);
    expect(m.secrets.keys()).toEqual([]);
  });

  it('lets go of their card, and takes it back when they are added again', async () => {
    const m = await make();
    const [kid] = m.services.state().profiles;
    expect(m.services.cards()[0]!.localProfileId).toBe(kid!.id);
    await m.services.removeKid(kid!.id);
    expect(m.services.cards()[0]!.localProfileId).toBeNull();
    expect(m.services.state()).toMatchObject({
      activeProfileId: null,
      activeCardVolumeId: null,
    });
    const again = await m.services.addKid({
      name: 'Ava',
      avatar: 'fox',
      color: '#FF7A00',
      account: { kind: 'folder', sourceId: m.source.id, folders: [] },
    });
    expect(m.services.cards()[0]!.localProfileId).toBe(again.profile.id);
  });
});

describe('editing a kid', () => {
  const changes = { name: 'Bea', avatar: 'owl', color: '#00A86B' };
  const owner = () =>
    (JSON.parse(readFileSync(join(card, '.offline-syncer/manifest.json'), 'utf8')) as CardManifest)
      .owner;

  it('keeps their ID, account and playlists, and renames them on their card', async () => {
    const m = await make();
    const [kid] = m.services.state().profiles;
    await m.services.setActiveProfile(kid!.id);
    const made = await m.services.editPlaylist({ op: 'create', name: 'Mine', trackIds: [] });
    const before = owner();
    expect(await m.services.editKid(kid!.id, changes)).toMatchObject({ id: kid!.id, ...changes });
    expect(owner()).toEqual({ ...before, ...changes });
    expect(owner().account!.userId).toBe('ava');
    await m.services.setActiveProfile(kid!.id);
    expect((await m.services.refreshLibrary()).playlists.map((p) => p.id)).toContain(
      made.playlistId,
    );
  });

  it('leaves a card that another computer wrote its own ID on alone', async () => {
    const m = await make();
    const [kid] = m.services.state().profiles;
    // Recognised by the account, but the profile ID on the card is not ours.
    const file = join(card, '.offline-syncer/manifest.json');
    const other = JSON.parse(readFileSync(file, 'utf8')) as CardManifest;
    other.owner = { ...other.owner, profileId: 'p-elsewhere' };
    for (const f of [file, `${file}.bak`]) writeFileSync(f, JSON.stringify(other));
    await m.watcher.pollAfresh();
    expect(m.services.cards()[0]!.localProfileId).toBe(kid!.id);
    const bytes = readFileSync(file, 'utf8');
    await m.services.editKid(kid!.id, changes);
    await m.services.selectCard(m.services.cards()[0]!.volumeId);
    expect(readFileSync(file, 'utf8')).toBe(bytes);
  });

  it('forgets what the old folders showed, and asks for the PIN', async () => {
    mkdirSync(join(base, 'music', 'Other'), { recursive: true });
    const m = await make();
    const [kid] = m.services.state().profiles;
    await m.services.setActiveProfile(kid!.id);
    expect((await m.services.refreshLibrary()).albums).toHaveLength(1);
    const session = m.services.session(kid!.id);
    await m.services.editKid(kid!.id, { ...changes, folders: [] });
    expect(m.services.session(kid!.id)).toBe(session);
    const edited = await m.services.editKid(kid!.id, { ...changes, folders: ['Other'] });
    expect(edited.folders).toEqual(['Other']);
    expect(m.services.session(kid!.id)).not.toBe(session);
    // Nor from what was saved, now or with the drive away.
    expect((await m.services.library()).albums).toEqual([]);
    await expect(
      m.services.editKid(kid!.id, { ...changes, folders: ['Nope'] }),
    ).rejects.toMatchObject({ appError: { code: 'invalid-input' } });
  });
});

describe('folder kids with the same name', () => {
  const account = (sourceId: string) => ({ kind: 'folder' as const, sourceId, folders: [] });
  const add = (m: Awaited<ReturnType<typeof make>>, name: string) =>
    m.services.addKid({ name, avatar: 'owl', color: '#00A86B', account: account(m.source.id) });
  const ids = () =>
    (
      JSON.parse(readFileSync(join(base, 'settings.json'), 'utf8')) as {
        profiles: { account: { userId: string } }[];
      }
    ).profiles.map((p) => p.account.userId);

  it('get IDs of their own, also after one of them is renamed', async () => {
    const m = await make();
    await add(m, 'AVA');
    const third = await add(m, 'Ava');
    expect(ids()).toEqual(['ava', 'ava-2', 'ava-3']);
    await m.services.editKid(third.profile.id, { name: 'Cleo', avatar: 'owl', color: '#00A86B' });
    await add(m, 'Ava');
    await add(m, 'Cleo');
    expect(ids()).toEqual(['ava', 'ava-2', 'ava-3', 'ava-4', 'cleo']);
  });
});

describe('giving a card to another kid', () => {
  const list = () =>
    JSON.parse(readFileSync(join(card, '.offline-syncer/manifest.json'), 'utf8')) as CardManifest;
  async function two() {
    const m = await make();
    const ben = await m.services.addKid({
      name: 'Ben',
      avatar: 'owl',
      color: '#00A86B',
      account: { kind: 'folder', sourceId: m.source.id, folders: [] },
    });
    const volumeId = m.services.cards()[0]!.volumeId;
    return { ...m, ben: ben.profile.id, volumeId };
  }

  it('hands it over and opens it as theirs', async () => {
    const m = await two();
    await m.services.changeCardOwner(m.volumeId, m.ben);
    expect(list().owner).toMatchObject({ profileId: m.ben, name: 'Ben' });
    expect(list().owner.account!.userId).toBe('ben');
    expect(m.services.cards()[0]!.localProfileId).toBe(m.ben);
    expect(m.services.state()).toMatchObject({
      activeProfileId: m.ben,
      activeCardVolumeId: m.volumeId,
    });
  });

  it('works on a card from another computer', async () => {
    const m = await two();
    const file = join(card, '.offline-syncer/manifest.json');
    const other = list();
    other.owner = {
      profileId: 'p-elsewhere',
      name: 'Zoe',
      avatar: 'cat',
      color: '#E0245E',
      account: { source: 'jellyfin', serverId: 'far', userId: 'z' },
    };
    for (const f of [file, `${file}.bak`]) writeFileSync(f, JSON.stringify(other));
    await m.watcher.pollAfresh();
    expect(m.services.cards()[0]!.localProfileId).toBeNull();
    await m.services.changeCardOwner(m.volumeId, m.ben);
    expect(list()).toMatchObject({ cardId: other.cardId, owner: { profileId: m.ben } });
  });

  it('needs the PIN, and waits for a load to end', async () => {
    const m = await two();
    const before = list();
    await m.putAlbum();
    const picked = list();
    const loading = await m.begin();
    await expect(m.services.changeCardOwner(m.volumeId, m.ben)).rejects.toMatchObject({
      appError: { code: 'card-busy' },
    });
    await loading.done;
    expect(list().owner).toEqual(before.owner);
    expect(picked.owner).toEqual(before.owner);
    // With a PIN set and not entered.
    (m.services as unknown as { deps: { parent: unknown } }).deps.parent = {
      require: () => {
        throw new ParentLockedError();
      },
    };
    await expect(m.services.changeCardOwner(m.volumeId, m.ben)).rejects.toMatchObject({
      appError: { code: 'parent-locked' },
    });
    expect(list().owner).toEqual(before.owner);
  });
});

describe('one song', () => {
  it('goes on the card by itself, is not asked about again, and comes off', async () => {
    const m = await make();
    const { tracks } = await m.services.albumTracks(m.album.id);
    const { id, name, albumId } = tracks[0]!;
    const put = (on: boolean) => m.services.setSelection({ type: 'Audio', id, name, albumId, on });
    const { selections, pendingAddBytes } = await put(true);
    expect(selections).toMatchObject([{ type: 'Audio', albumId, pending: 'add', songs: 1 }]);
    expect(pendingAddBytes).toBeGreaterThan(0);
    await m.load();
    addSong(3);
    await m.check();
    expect(await m.picks()).toEqual([['Song 1', null, 1]]);
    m.forget();
    expect((await m.check())!.pendingChanges).toBe(0);
    await put(false);
    await m.load();
    expect(await m.picks()).toEqual([]);
    const list = await m.services.cardContents();
    expect(list.ourBytes).toBe(0);
  });

  it('is refused for a chapter of an audiobook', async () => {
    const m = await make();
    const chapter = { type: 'Audio', id: partId('x', 1), name: 'One', on: true } as const;
    await expect(m.services.setSelection(chapter)).rejects.toMatchObject({
      appError: { code: 'invalid-input' },
    });
  });
});

describe('options', () => {
  it('are saved one at a time, and the card limit takes effect at once', async () => {
    const m = await make();
    await m.services.setOptions({ bitrate: 192_000 });
    await m.services.setOptions({ previewSeconds: 30, player: 'modern' });
    expect(m.services.state().options).toEqual({
      player: 'modern',
      bitrate: 192_000,
      previewVolume: 0.7,
      previewSeconds: 30,
      maxCardBytes: 256 * 1024 ** 3,
    });
    await expect(m.services.setOptions({ player: 'nope' })).rejects.toThrow('Unknown player');
    const again = vi.spyOn(m.watcher, 'pollAfresh');
    await m.services.setOptions({ maxCardBytes: 512 * 1024 ** 3, previewSeconds: null });
    expect(again).toHaveBeenCalled();
    expect(m.services.state().options.previewSeconds).toBeNull();
  });

  it('leave the card limit alone during a load', async () => {
    const m = await make();
    await m.putAlbum();
    const { done } = await m.begin();
    await expect(m.services.setOptions({ maxCardBytes: 1e12 })).rejects.toMatchObject({
      appError: { code: 'card-busy' },
    });
    await done;
  });
});
