import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FetchLike } from '../net/fetch';
import { SecretStore, plaintextCipher } from '../storage/secretStore';
import { SettingsStore } from '../storage/settingsStore';
import { AppServices } from './services';
import { ParentLock } from './parentLock';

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

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sign-in-'));
    server = fakeJellyfin();
    logged = [];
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
