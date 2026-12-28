import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CardView } from '@shared/ipc';
import type { FetchLike } from '../net/fetch';
import { SecretStore, plaintextCipher } from '../storage/secretStore';
import { SettingsStore } from '../storage/settingsStore';
import { AppServices, type ServicesDeps } from './services';
import { ParentLock } from './parentLock';
import type { SyncController } from './syncController';

/** A Jellyfin server with two accounts: just enough to sign in and list an empty library. */
function fakeJellyfin() {
  const state = {
    users: {
      ava: { id: 'u-ava', password: 'ava-pass' },
      ben: { id: 'u-ben', password: 'ben-pass' },
    },
    /** Status for library requests; 200 answers them. */
    status: 200,
    down: false,
    signIns: [] as string[],
    token: 0,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch: FetchLike = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (state.down) throw new TypeError('fetch failed');
    if (url.pathname === '/System/Info/Public')
      return json({ Id: 'server-1', ServerName: 'Den', Version: '12.0.0' });
    if (url.pathname === '/Users/AuthenticateByName') {
      const { Username, Pw } = (await request.json()) as { Username: string; Pw: string };
      state.signIns.push(Username);
      const user = state.users[Username.toLowerCase() as 'ava' | 'ben'];
      if (!user || user.password !== Pw) return json({}, 401);
      return json({ AccessToken: `token-${++state.token}`, User: { Id: user.id, Name: Username } });
    }
    if (url.pathname === '/Users/Me' || url.pathname.startsWith('/Users/'))
      return json({
        Policy: { EnableContentDownloading: true, EnableAudioPlaybackTranscoding: true },
      });
    if (state.status !== 200) return json({}, state.status);
    return json({ Items: [], TotalRecordCount: 0 });
  };
  return { state, fetch };
}

describe('signing a kid in again', () => {
  let dir: string;
  let server: ReturnType<typeof fakeJellyfin>;
  let settings: SettingsStore;
  let secrets: SecretStore;
  let parent: ParentLock;
  let services: AppServices;
  let ava: string;
  let logged: string[];
  let running: boolean;
  /** The card in the machine, once a test puts one in. */
  let inserted: CardView[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sign-in-'));
    server = fakeJellyfin();
    logged = [];
    running = false;
    inserted = [];
    settings = new SettingsStore(join(dir, 'settings.json'));
    await settings.load();
    secrets = new SecretStore(join(dir, 'secrets.json'), plaintextCipher);
    await secrets.load();
    parent = new ParentLock(
      () => settings.get().pin,
      async (pin) => {
        await settings.update((s) => {
          s.pin = pin;
        });
      },
    );
    services = new AppServices({
      settings,
      secrets,
      parent,
      fetch: server.fetch,
      cacheRoot: join(dir, 'cache'),
      playlistRoot: join(dir, 'playlists'),
      converter: { available: async () => true, toMp3: async () => Buffer.from('mp3') },
      encodeImage: () => null,
      deviceId: 'tl-test-device',
      deviceName: 'test',
      appVersion: '0.0.1',
      log: (_level, message) => logged.push(message),
      // Just enough of a card and a load to have one running.
      devices: {
        watcher: {
          cards: () => inserted,
          volume: () => inserted[0],
          allVolumes: () => [],
          pollAfresh: async () => inserted,
        },
        music: { fresh: async () => 'no' },
      } as unknown as NonNullable<ServicesDeps['devices']>,
      sync: {
        status: () => ({ running, progress: null, waitingFor: null }),
        start: () => void (running = true),
        waitingFor: () => null,
        lastLoad: () => null,
        onLost: () => undefined,
        onFinished: () => undefined,
      } as unknown as SyncController,
    });
    const source = await services.connectSource({ kind: 'jellyfin', url: 'https://jelly.home' });
    const add = async (name: string, password: string) =>
      (
        await services.addKid({
          name,
          avatar: 'fox',
          color: '#FF7A00',
          account: { kind: 'jellyfin', sourceId: source.id, userName: name, password },
        })
      ).profile.id;
    ava = await add('Ava', 'ava-pass');
    await add('Ben', 'ben-pass');
    await services.setActiveProfile(ava);
    await services.refreshLibrary();
    server.state.signIns.length = 0;
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const stored = async () => [
    await readFile(join(dir, 'secrets.json'), 'utf8'),
    await readFile(join(dir, 'settings.json'), 'utf8'),
  ];
  const signIn = (userName: string, password: string, id = ava) =>
    services.signInKid(id, { kind: 'jellyfin', userName, password });
  const profile = () => services.state().profiles.find((p) => p.id === ava)!;

  it('stores the new token and clears the notice, keeping the kid', async () => {
    server.state.status = 401;
    expect(await services.refreshLibrary()).toMatchObject({ signedOut: true, offline: false });
    expect(profile()).toMatchObject({ expired: true, signedIn: true });
    const before = secrets.get(`jellyfin-token:${ava}`);
    server.state.status = 200;
    const { profile: after } = await signIn('Ava', 'ava-pass');
    expect(after).toMatchObject({ id: ava, accountName: 'Ava' });
    expect(after.expired).toBeUndefined();
    expect(secrets.get(`jellyfin-token:${ava}`)).not.toBe(before);
    expect((await services.refreshLibrary()).signedOut).toBeUndefined();
    expect(logged.join('\n')).not.toMatch(/ava-pass|token-\d/);
  });

  it('refuses another account and changes nothing', async () => {
    // An account no kid here has, so the server has to be asked who it is.
    await settings.update((s) => {
      s.profiles = s.profiles.filter((p) => p.name !== 'Ben');
    });
    const before = await stored();
    await expect(signIn('ben', 'ben-pass')).rejects.toMatchObject({
      appError: { code: 'wrong-account' },
    });
    expect(server.state.signIns).toEqual(['ben']);
    expect(await stored()).toEqual(before);
  });

  it("turns down another kid's name without signing in as them", async () => {
    const before = await stored();
    await expect(signIn(' BEN ', 'ben-pass')).rejects.toMatchObject({
      appError: { code: 'wrong-account' },
    });
    expect(server.state.signIns).toEqual([]);
    expect(await stored()).toEqual(before);
  });

  it('changes nothing for a wrong password', async () => {
    const before = await stored();
    await expect(signIn('Ava', 'nope')).rejects.toMatchObject({ code: 'unauthorized' });
    expect(await stored()).toEqual(before);
  });

  it('waits while a card is loading for that kid, and only for them', async () => {
    const ben = services.state().profiles.find((p) => p.name === 'Ben')!.id;
    inserted = [{ volumeId: 'v', cardId: 'c', localProfileId: ava, problems: [] } as never];
    await services.selectCard('v');
    await services.startSync();
    const before = await stored();
    await expect(signIn('Ava', 'ava-pass')).rejects.toMatchObject({
      appError: { code: 'card-busy' },
    });
    expect(server.state.signIns).toEqual([]);
    expect(await stored()).toEqual(before);
    // Another kid's sign-in has nothing to do with this load.
    await signIn('Ben', 'ben-pass', ben);
    running = false;
    await signIn('Ava', 'ava-pass');
  });

  it('needs the PIN, before anything is sent', async () => {
    await parent.setPin('2468');
    parent.lock();
    const before = await stored();
    await expect(signIn('Ava', 'ava-pass')).rejects.toMatchObject({
      appError: { code: 'parent-locked' },
    });
    expect(server.state.signIns).toEqual([]);
    expect(await stored()).toEqual(before);
  });

  const token = (id: string) => secrets.get(`jellyfin-token:${id}`);
  const addKid = (name: string, userName: string, password: string) =>
    services.addKid({
      name,
      avatar: 'owl',
      color: '#7B3FE4',
      account: { kind: 'jellyfin', sourceId: 'server-1', userName, password },
    });

  it("turns down a new kid on another kid's account, naming them, before the server hears", async () => {
    const before = await stored();
    await expect(addKid('Cleo', ' AVA ', 'ava-pass')).rejects.toMatchObject({
      appError: { code: 'account-taken', kid: 'Ava' },
    });
    expect(server.state.signIns).toEqual([]);
    expect(await stored()).toEqual(before);
  });

  it('keeps a kid signed in when their renamed account is tried for a new kid', async () => {
    server.state.users = { ...server.state.users, eva: server.state.users.ava } as never;
    const before = token(ava);
    await expect(addKid('Cleo', 'eva', 'ava-pass')).rejects.toMatchObject({
      appError: { code: 'account-taken', kid: 'Ava' },
    });
    expect(services.state().profiles.map((p) => p.name)).toEqual(['Ava', 'Ben']);
    // The server ended the old one; the new one is Ava's.
    expect(token(ava)).not.toBe(before);
    expect(profile().accountName).toBe('eva');
  });

  it("keeps the other kid signed in when their renamed account is tried for a kid's own", async () => {
    server.state.users = { ...server.state.users, benny: server.state.users.ben } as never;
    const ben = services.state().profiles[1]!.id;
    const before = [token(ava), token(ben)];
    await expect(signIn('benny', 'ben-pass')).rejects.toMatchObject({
      appError: { code: 'wrong-account' },
    });
    expect(token(ava)).toBe(before[0]);
    expect(token(ben)).not.toBe(before[1]);
  });

  it('signs in both kids who already share an account', async () => {
    const ben = services.state().profiles[1]!.id;
    await settings.update((s) => {
      s.profiles[1]!.account = s.profiles[0]!.account;
    });
    await signIn('Ava', 'ava-pass');
    expect(token(ben)).toBe(token(ava));
  });

  it("finds a shared account's card by the name on it, else by the account", async () => {
    const ben = services.state().profiles[1]!.id;
    await settings.update((s) => {
      s.profiles[1]!.account = s.profiles[0]!.account;
    });
    const account = { source: 'jellyfin' as const, serverId: 'server-1', userId: 'u-ava' };
    const owner = { profileId: 'elsewhere', avatar: 'fox', color: '#FF7A00', account };
    expect(services.matchProfile({ ...owner, name: 'Ben' })).toBe(ben);
    expect(services.matchProfile({ ...owner, name: 'Ava' })).toBe(ava);
    expect(services.matchProfile({ ...owner, name: 'Someone' })).toBe(ava);
    expect(services.matchProfile({ ...owner, name: 'Ava', profileId: ben })).toBe(ben);
    expect(
      services.matchProfile({ ...owner, name: 'Ava', account: { ...account, userId: 'x' } }),
    ).toBeNull();
  });

  it.each([
    ['unauthorized', () => (server.state.status = 401), { signedOut: true, offline: false }],
    ['forbidden', () => (server.state.status = 403), { offline: true }],
    ['an unexpected answer', () => (server.state.status = 418), { offline: true }],
    ['a server error', () => (server.state.status = 500), { offline: true }],
    ['no answer', () => (server.state.down = true), { offline: true }],
  ])('keeps showing the saved library after %s', async (_name, broken, expected) => {
    broken();
    const view = await services.refreshLibrary();
    expect(view).toMatchObject(expected);
    expect(view.signedOut).toBe('signedOut' in expected ? true : undefined);
  });
});

describe('removing', () => {
  let dir: string;
  let settings: SettingsStore;
  let parent: ParentLock;
  let services: AppServices;
  let running: boolean;
  let opened: number;
  let kid: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'accounts-'));
    running = false;
    opened = 0;
    settings = new SettingsStore(join(dir, 'settings.json'));
    await settings.load();
    const secrets = new SecretStore(join(dir, 'secrets.json'), plaintextCipher);
    await secrets.load();
    parent = new ParentLock(
      () => settings.get().pin,
      async (pin) => {
        await settings.update((s) => {
          s.pin = pin;
        });
      },
    );
    services = new AppServices({
      settings,
      secrets,
      parent,
      sync: {
        status: () => ({ running, progress: null, waitingFor: null }),
        onLost: () => undefined,
        onFinished: () => undefined,
        lastLoad: () => null,
      } as unknown as SyncController,
      fetch,
      cacheRoot: join(dir, 'cache'),
      playlistRoot: join(dir, 'playlists'),
      converter: { available: async () => true, toMp3: async () => Buffer.from('mp3') },
      encodeImage: () => null,
      deviceId: 'tl-test-device',
      deviceName: 'test',
      appVersion: '0.0.1',
      openLog: async () => void opened++,
    });
    const source = await services.connectSource({ kind: 'folder', path: dir });
    kid = (
      await services.addKid({
        name: 'Ava',
        avatar: 'fox',
        color: '#FF7A00',
        account: { kind: 'folder', sourceId: source.id, folders: [] },
      })
    ).profile.id;
  });
  // The first folder scan may still be writing its cache.
  afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 10 }));

  it('keeps a kid while a card is being loaded', async () => {
    running = true;
    await expect(services.removeKid(kid)).rejects.toMatchObject({
      appError: { code: 'card-busy' },
    });
    expect(services.state().profiles).toHaveLength(1);
    running = false;
    await services.removeKid(kid);
    expect(services.state().profiles).toEqual([]);
  });

  it('opens the log only for a grown-up', async () => {
    await parent.setPin('2468');
    parent.lock();
    await expect(services.openLog()).rejects.toMatchObject({
      appError: { code: 'parent-locked' },
    });
    expect(opened).toBe(0);
    await parent.unlock('2468');
    await services.openLog();
    expect(opened).toBe(1);
  });

  it('needs the PIN for every kind of removal', async () => {
    const [source] = services.state().sources;
    await parent.setPin('2468');
    parent.lock();
    const locked = { appError: { code: 'parent-locked' } };
    await expect(services.removeKid(kid)).rejects.toMatchObject(locked);
    await expect(services.removeSource(source!.id)).rejects.toMatchObject(locked);
    await expect(services.setKidBooks(kid, null)).rejects.toMatchObject(locked);
    await expect(services.setParentPin(null)).rejects.toMatchObject(locked);
    expect(services.state().profiles).toHaveLength(1);
    expect(services.state().sources).toHaveLength(1);
    expect(services.parentStatus().pinSet).toBe(true);
  });
});
