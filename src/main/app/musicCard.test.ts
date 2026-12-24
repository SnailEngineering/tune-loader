import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { song } from '../../../test/unit-helpers';
import { CardStore } from '../cards/cardStore';
import { FfmpegConverter } from '../convert/ffmpeg';
import { FakeDeviceProvider } from '../devices/adapters/fake';
import { EjectError } from '../devices/types';
import { MusicDrives, musicDriveSettings } from '../devices/musicDrives';
import { DeviceWatcher } from '../devices/watcher';
import { SecretStore, plaintextCipher } from '../storage/secretStore';
import { SettingsStore } from '../storage/settingsStore';
import { AppServices, toAppError } from './services';
import { SyncController } from './syncController';

/** The drive the family's music is on must never be changed as a card. */
let base: string;
let drive: string;
let card: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'music-card-')));
  drive = join(base, 'drive');
  card = join(base, 'card');
  song(base, 'music/Band/Alb/01.mp3', { title: 'One', album: 'Alb', artist: 'Band' });
  song(drive, 'Family/Band/Alb/01.mp3', { title: 'Only copy', album: 'Alb', artist: 'Band' });
  mkdirSync(card);
});
afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));

async function make() {
  const settings = new SettingsStore(join(base, 'settings.json'));
  await settings.load();
  const secrets = new SecretStore(join(base, 'secrets.json'), plaintextCipher);
  await secrets.load();
  const cards = new CardStore(join(base, 'backups'), '0.0.1');
  const provider = new FakeDeviceProvider([drive, card]);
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
    restorable: (mount, volume, found) => cards.restorable(mount, volume, found),
    matchProfile: (owner) => services.matchProfile(owner),
    onChange: (list) => services.onCardsChanged(list),
  });
  const sync = new SyncController({
    cards,
    stagingRoot: join(base, 'staging'),
    push: () => undefined,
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
  // The first tag scan writes into `base`: let it finish before the test cleans up.
  await services.session(kid.profile.id).source.listAlbums();
  await watcher.poll();
  return { services, settings, watcher, sync, provider, profileId: kid.profile.id };
}

type Made = Awaited<ReturnType<typeof make>>;
const idOf = (m: Made, mount: string) =>
  m.services.cards().find((c) => c.mountPoint === mount)!.volumeId;

/** Add the source behind the watcher's back, so its card list is out of date. */
const sneakSource = (m: Made, path: string) =>
  m.settings.update((s) => {
    s.sources.push({ kind: 'folder', id: 'late', name: 'late', path });
  });

const protectedError = { appError: { code: 'card-protected' } };

describe('a drive with the music library on it', () => {
  it('cannot be claimed, even before the card list has noticed', async () => {
    const m = await make();
    await sneakSource(m, join(drive, 'Family'));
    await expect(m.services.claimCard(idOf(m, drive), m.profileId)).rejects.toMatchObject(
      protectedError,
    );
    expect(existsSync(join(drive, '.offline-syncer'))).toBe(false);
  });

  it('refuses picks, take-offs and loading once it holds music', async () => {
    const m = await make();
    await m.services.claimCard(idOf(m, card), m.profileId);
    song(card, 'Stuff/old.mp3');
    const [other] = await m.services.otherStuff();
    await sneakSource(m, join(card, 'Stuff'));
    // Each refusal starts a new poll, which would drop the card: hold the old list.
    m.watcher.pollAfresh = async () => m.watcher.cards();
    const pick = { type: 'MusicAlbum' as const, id: 'x', name: 'x', on: true };
    await expect(m.services.setSelection(pick)).rejects.toMatchObject(protectedError);
    await expect(m.services.setSelection({ ...pick, on: false })).rejects.toMatchObject(
      protectedError,
    );
    for (const on of [true, false])
      await expect(m.services.setOtherRemoval(other!.id, on)).rejects.toMatchObject(protectedError);
    await expect(m.services.startSync()).rejects.toMatchObject(protectedError);
    expect(m.sync.isRunning()).toBe(false);
    expect((await m.services.cardContents()).pendingChanges).toBe(0);
  });

  it('becomes protected when its folder is added after it was claimed', async () => {
    const m = await make();
    await m.services.claimCard(idOf(m, drive), m.profileId);
    expect(m.services.state().activeCardVolumeId).toBe(idOf(m, drive));
    await m.services.connectSource({ kind: 'folder', path: join(drive, 'Family') });
    const listed = m.services.cards().find((c) => c.mountPoint === drive)!;
    expect(listed.problems).toEqual(['holds-music']);
    expect(m.services.state().activeCardVolumeId).toBeNull();
    await expect(m.services.selectCard(listed.volumeId)).rejects.toMatchObject(protectedError);
  });

  it('cannot have its list restored or set up again', async () => {
    const m = await make();
    const volumeId = idOf(m, drive);
    await m.services.claimCard(volumeId, m.profileId);
    const dir = join(drive, '.offline-syncer');
    for (const name of ['manifest.json', 'manifest.json.bak'])
      writeFileSync(join(dir, name), '{ broken');
    await m.watcher.poll();
    const contents = () => readdirSync(dir).map((n) => [n, readFileSync(join(dir, n), 'utf8')]);
    const before = contents();
    const tries = async () => {
      await expect(m.services.restoreCard(volumeId)).rejects.toMatchObject(protectedError);
      await expect(m.services.startCardOver(volumeId, m.profileId)).rejects.toMatchObject(
        protectedError,
      );
      expect(contents()).toEqual(before);
    };
    await sneakSource(m, join(drive, 'Family'));
    m.watcher.pollAfresh = async () => m.watcher.cards();
    await tries(); // the card list still says damaged
    await m.watcher.poll();
    expect(m.services.cards().find((c) => c.volumeId === volumeId)!.problems).toEqual([
      'holds-music',
    ]);
    await tries();
  });

  it('cannot be added as a source while it is being loaded', async () => {
    const m = await make();
    const volumeId = idOf(m, card);
    await m.services.claimCard(volumeId, m.profileId);
    song(card, 'Family/x.mp3');
    m.sync.isRunning = (id) => !id || id === volumeId;
    await expect(
      m.services.connectSource({ kind: 'folder', path: join(card, 'Family') }),
    ).rejects.toMatchObject({ appError: { code: 'card-busy' } });
    expect(m.settings.get().sources).toHaveLength(1);
  });
});

describe('taking out several cards', () => {
  it('ejects them all, and one that is busy keeps only itself in', async () => {
    const m = await make();
    const [a, b] = [idOf(m, drive), idOf(m, card)];
    const eject = m.provider.eject.bind(m.provider);
    const spy = vi.spyOn(m.provider, 'eject').mockImplementation(async (v) => {
      if (v.mountPoint === drive) throw new EjectError('busy', 'in use');
      return eject(v);
    });
    expect(await m.services.ejectCards([a, b])).toEqual([
      { volumeId: a, error: { code: 'card-busy', message: 'in use' } },
      { volumeId: b, error: null },
    ]);
    expect(m.services.cards().map((c) => c.volumeId)).toEqual([a]);
    spy.mockRestore();
    expect(await m.services.ejectCards([a, a])).toEqual([{ volumeId: a, error: null }]);
    expect(m.services.cards()).toEqual([]);
  });

  it('counts one that left with another part of the same drive as out', async () => {
    const m = await make();
    const ids = [idOf(m, drive), idOf(m, card)];
    const eject = m.provider.eject.bind(m.provider);
    const volumes = m.watcher.allVolumes();
    vi.spyOn(m.provider, 'eject').mockImplementationOnce(async () => {
      for (const v of volumes) await eject(v);
      throw new EjectError('failed', 'no such disk');
    });
    expect(await m.services.ejectCards(ids)).toEqual(
      ids.map((volumeId) => ({ volumeId, error: null })),
    );
  });
});
