import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncEvent } from '@shared/ipc';
import { song } from '../../../test/unit-helpers';
import { CardStore } from '../cards/cardStore';
import { FfmpegConverter } from '../convert/ffmpeg';
import { FakeDeviceProvider } from '../devices/adapters/fake';
import { MusicDrives, musicDriveSettings } from '../devices/musicDrives';
import { DeviceWatcher } from '../devices/watcher';
import { SecretStore, plaintextCipher } from '../storage/secretStore';
import { SettingsStore } from '../storage/settingsStore';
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
  const load = async () => {
    const done = new Promise<void>((r) => (finished = r));
    await services.startSync();
    await done;
  };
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
  return { services, album, load, picks, check, putAlbum, forget, moveKid, source };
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
