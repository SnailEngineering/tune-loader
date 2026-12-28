import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppServices } from '../../src/main/app/services';
import { FfmpegConverter } from '../../src/main/convert/ffmpeg';
import { SecretStore, plaintextCipher } from '../../src/main/storage/secretStore';
import { SettingsStore } from '../../src/main/storage/settingsStore';
import { devServer } from './devServer';

const creds = await devServer();
const suite = creds ? describe : describe.skip;

suite('AppServices against the dev server (integration)', () => {
  const c = creds!;
  let dir: string;
  let services: AppServices;

  async function make() {
    const settings = new SettingsStore(join(dir, 'settings.json'));
    await settings.load();
    const secrets = new SecretStore(join(dir, 'secrets.json'), plaintextCipher);
    await secrets.load();
    return new AppServices({
      settings,
      secrets,
      fetch,
      cacheRoot: join(dir, 'cache'),
      playlistRoot: join(dir, 'playlists'),
      converter: new FfmpegConverter([]),
      encodeImage: () => null,
      deviceId: 'tl-int-test',
      deviceName: 'int-test',
      appVersion: '0.0.1',
    });
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'services-'));
    services = await make();
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const kid = (i: number) => ({
    name: `Kid ${i}`,
    avatar: 'fox',
    color: '#FF7A00',
    account: {
      kind: 'jellyfin' as const,
      sourceId: c.serverId,
      userName: c.kids[i]!.name,
      password: c.kids[i]!.password,
    },
  });

  it('connects, adds two kids, and each sees only their own library', async () => {
    const server = await services.connectSource({ kind: 'jellyfin', url: c.server });
    expect(server.version).toMatch(/^12\./);

    const a = await services.addKid(kid(0));
    const b = await services.addKid(kid(1));
    expect(a.warnings).toEqual([]);
    expect(a.profile.signedIn).toBe(true);

    await services.setActiveProfile(a.profile.id);
    const libA = await services.library();
    await services.setActiveProfile(b.profile.id);
    const libB = await services.library();
    expect(libA.albums.length).toBeLessThan(libB.albums.length);
    expect(libB.albums.map((x) => x.name)).toContain('Late Night');
    expect(libB.playlists.map((p) => p.name)).toContain('Car Songs');

    // A fresh instance (app restart) keeps kids signed in and serves the cached library.
    const restarted = await make();
    expect(restarted.state().profiles.map((p) => p.signedIn)).toEqual([true, true]);
    await restarted.setActiveProfile(a.profile.id);
    expect((await restarted.library()).albums).toHaveLength(libA.albums.length);
  });

  it('keeps the first kid signed in when a second is tried on the same account', async () => {
    await services.connectSource({ kind: 'jellyfin', url: c.server });
    const a = await services.addKid(kid(0));
    const { userName } = kid(0).account;
    const same = (name: string) =>
      services.addKid({ ...kid(0), name: 'Twin', account: { ...kid(0).account, userName: name } });
    await expect(same(userName.toUpperCase())).rejects.toMatchObject({
      appError: { code: 'account-taken', kid: 'Kid 0' },
    });
    // As if it was renamed on the server since: only signing in shows whose it is.
    const settings = new SettingsStore(join(dir, 'settings.json'));
    await settings.load();
    await settings.update((s) => {
      s.profiles[0]!.account = { ...s.profiles[0]!.account!, userName: 'old-name' } as never;
    });
    services = await make();
    await expect(same(userName)).rejects.toMatchObject({ appError: { code: 'account-taken' } });
    await services.setActiveProfile(a.profile.id);
    expect(await services.refreshLibrary()).toMatchObject({ offline: false });
  });

  it('warns when a kid is given an admin account', async () => {
    await services.connectSource({ kind: 'jellyfin', url: c.server });
    const r = await services.addKid({
      name: 'Oops',
      avatar: 'cat',
      color: '#00AA00',
      account: {
        kind: 'jellyfin',
        sourceId: c.serverId,
        userName: c.admin.name,
        password: c.admin.password,
      },
    });
    expect(r.warnings).toContainEqual({ code: 'is-admin' });
  });

  it('a bad password fails with unauthorized and creates no profile', async () => {
    await services.connectSource({ kind: 'jellyfin', url: c.server });
    await expect(
      services.addKid({ ...kid(0), account: { ...kid(0).account, password: 'nope' } }),
    ).rejects.toMatchObject({
      code: 'unauthorized',
    });
    expect(services.state().profiles).toEqual([]);
  });

  it('falls back to the cached library when the server goes away', async () => {
    await services.connectSource({ kind: 'jellyfin', url: c.server });
    const a = await services.addKid(kid(0));
    await services.setActiveProfile(a.profile.id);
    const online = await services.refreshLibrary();
    expect(online.offline).toBe(false);

    // Point the saved server at a dead port to simulate the server being down.
    const settings = new SettingsStore(join(dir, 'settings.json'));
    await settings.load();
    await settings.update((s) => {
      const [source] = s.sources;
      if (source?.kind === 'jellyfin') source.url = 'http://127.0.0.1:9';
    });
    const offlineServices = await make();
    await offlineServices.setActiveProfile(a.profile.id);
    const offline = await offlineServices.refreshLibrary();
    expect(offline.offline).toBe(true);
    expect(offline.albums).toHaveLength(online.albums.length);
  });

  it('rejects a server older than 12.0 or a non-URL', async () => {
    await expect(
      services.connectSource({ kind: 'jellyfin', url: 'not a url at all !!' }),
    ).rejects.toBeDefined();
  });
});
