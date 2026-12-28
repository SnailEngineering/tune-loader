import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppServices } from '../app/services';
import type { AudioConverter } from '../convert/ffmpeg';
import type { FetchLike } from '../net/fetch';
import { plaintextCipher, SecretStore } from '../storage/secretStore';
import { SettingsStore } from '../storage/settingsStore';
import { PlexIds, toAlbum, toPlaylist, toTrack } from './mapping';

/** plex.tv and one Plex server, as far as Tune Loader uses them. */
function fakePlex() {
  const state = {
    signedIn: false,
    host: 'https://10-0-0-2.abc.plex.direct:32400',
    downloads: true,
    /** The token plex.tv accepts for the grown-up's account. */
    account: 'account',
    calls: [] as { url: URL; token: string | null; method: string }[],
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const users = [
    { uuid: 'u-admin', title: 'Parent', admin: true, protected: true },
    { uuid: 'u-ava', title: 'Ava', protected: true },
    { uuid: 'u-out', title: 'No access' },
  ];
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    const token = new Headers(init?.headers).get('x-plex-token');
    state.calls.push({ url, token, method: init?.method ?? 'GET' });
    if (url.host === 'clients.plex.tv') {
      const path = url.pathname.replace('/api/v2', '');
      if (path === '/pins') return json({ id: 7, code: 'CODE' }, 201);
      if (path === '/pins/7') return json({ authToken: state.signedIn ? 'account' : null });
      if (path === '/home/users') return token === state.account ? json({ users }) : json({}, 401);
      const who = /^\/home\/users\/(.+)\/switch$/.exec(path)?.[1];
      if (who) {
        const locked = users.find((u) => u.uuid === who)?.protected;
        if (locked && url.searchParams.get('pin') !== '1234') return json({}, 401);
        return json({ authToken: `tv-${who}` });
      }
      if (path === '/resources')
        return json([
          { name: 'Shield', provides: 'player', clientIdentifier: 'x' },
          ...(token === 'tv-u-out'
            ? []
            : [
                {
                  name: 'Den',
                  provides: 'server',
                  clientIdentifier: 'server-1',
                  accessToken: `pms-${token}`,
                  connections: [
                    { uri: 'http://10.0.0.2:32400', local: true },
                    { uri: 'https://dead.plex.direct:32400', local: true },
                    { uri: state.host, local: true },
                  ],
                },
              ]),
        ]);
    }
    if (url.origin !== state.host) throw new TypeError('fetch failed');
    if (url.pathname === '/identity')
      return json({ MediaContainer: { machineIdentifier: 'server-1', version: '1.43' } });
    if (!token?.startsWith('pms-')) return json({}, 401);
    if (url.pathname === '/library/sections')
      return json({ MediaContainer: { Directory: [{ key: '1', type: 'artist' }] } });
    if (url.pathname === '/library/sections/1/all') {
      const type = url.searchParams.get('type');
      const item =
        type === '10'
          ? { ratingKey: '3', title: 'T', Media: [{ Part: [{ key: '/library/parts/1/f.mp3' }] }] }
          : { ratingKey: type === '9' ? '2' : '1', title: 'X', parentRatingKey: '1' };
      return json({ MediaContainer: { totalSize: 1, Metadata: [item] } });
    }
    if (url.pathname === '/library/parts/1/f.mp3')
      return new Response('x', { status: state.downloads ? 206 : 403 });
    if (url.pathname === '/playlists') return json({ MediaContainer: { size: 0 } });
    return json({}, 404);
  };
  return { state, fetch };
}

describe('Plex through AppServices', () => {
  let dir: string;
  let services: AppServices;
  let plex: ReturnType<typeof fakePlex>;
  let opened: string[];
  let hasFfmpeg: boolean;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plex-'));
    plex = fakePlex();
    opened = [];
    hasFfmpeg = true;
    const settings = new SettingsStore(join(dir, 'settings.json'));
    const secrets = new SecretStore(join(dir, 'secrets.json'), plaintextCipher);
    const converter: AudioConverter = {
      available: async () => hasFfmpeg,
      toMp3: async () => Buffer.from('mp3'),
    };
    services = new AppServices({
      settings,
      secrets,
      fetch: plex.fetch,
      cacheRoot: join(dir, 'cache'),
      playlistRoot: join(dir, 'playlists'),
      converter,
      encodeImage: () => null,
      openExternal: async (url) => void opened.push(url),
      deviceId: 'tl-test-device',
      deviceName: 'test',
      appVersion: '0.0.1',
    });
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  async function connect() {
    await services.startPlexSignIn();
    plex.state.signedIn = true;
    await services.pollPlexSignIn();
    return services.connectSource({ kind: 'plex', serverId: 'server-1' });
  }
  const kid = (userId: string, pin?: string) => ({
    name: 'Ava',
    avatar: 'fox',
    color: '#FF7A00',
    account: { kind: 'plex' as const, sourceId: 'server-1', userId, pin },
  });

  it('signs in through the browser, then lists servers', async () => {
    expect(await services.pollPlexSignIn()).toEqual({ status: 'expired' });
    await services.startPlexSignIn();
    expect(opened[0]).toMatch(/^https:\/\/app\.plex\.tv\/auth#\?.*code=CODE/);
    expect(await services.pollPlexSignIn()).toEqual({ status: 'waiting' });
    plex.state.signedIn = true;
    expect(await services.pollPlexSignIn()).toEqual({
      status: 'ready',
      servers: [{ id: 'server-1', name: 'Den' }],
    });
  });

  it('picks a working HTTPS address and sends no token while looking', async () => {
    const source = await connect();
    expect(source).toMatchObject({ kind: 'plex', name: 'Den', location: plex.state.host });
    expect(plex.state.calls.some((c) => c.url.protocol === 'http:')).toBe(false);
    expect(plex.state.calls.filter((c) => c.url.pathname === '/identity' && c.token)).toEqual([]);
  });

  it("gives each kid their own server token, never the grown-up's", async () => {
    await connect();
    expect((await services.accountChoices('server-1')).plexUsers.map((u) => u.name)).toEqual([
      'Parent',
      'Ava',
      'No access',
    ]);
    const { profile, warnings } = await services.addKid(kid('u-ava', '1234'));
    expect(warnings).toEqual([]);
    expect(profile).toMatchObject({ accountName: 'Ava', signedIn: true });
    plex.state.calls.length = 0;
    await services.setActiveProfile(profile.id);
    const library = await services.library();
    expect(library.albums).toHaveLength(1);
    expect(new Set(plex.state.calls.map((c) => c.token))).toEqual(new Set(['pms-tv-u-ava']));
    expect(JSON.stringify([services.state(), library])).not.toMatch(/pms-|tv-u|"account"/);
  });

  it('lets two kids be the same person, and says so', async () => {
    await connect();
    expect((await services.addKid(kid('u-ava', '1234'))).warnings).toEqual([]);
    const { warnings } = await services.addKid(kid('u-ava', '1234'));
    expect(warnings).toEqual([{ code: 'shared-account' }]);
    expect(services.state().profiles.map((p) => p.signedIn)).toEqual([true, true]);
  });

  it('explains a wrong PIN, no access, no downloads and no ffmpeg', async () => {
    await connect();
    await expect(services.addKid(kid('u-ava', '0000'))).rejects.toMatchObject({
      code: 'unauthorized',
    });
    await expect(services.addKid(kid('u-out'))).rejects.toMatchObject({
      appError: { code: 'forbidden' },
    });
    expect(services.state().profiles).toEqual([]);
    plex.state.downloads = false;
    hasFfmpeg = false;
    const { warnings } = await services.addKid(kid('u-admin', '1234'));
    expect(warnings.map((w) => w.code).sort()).toEqual(['is-admin', 'no-converter', 'no-download']);
  });

  it('signs a kid in again with their PIN, or leaves everything as it was', async () => {
    await connect();
    const { profile } = await services.addKid(kid('u-ava', '1234'));
    const secrets = () => readFile(join(dir, 'secrets.json'), 'utf8');
    const before = await secrets();

    await expect(
      services.signInKid(profile.id, { kind: 'plex', pin: '0000' }),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    plex.state.account = 'another';
    await expect(
      services.signInKid(profile.id, { kind: 'plex', pin: '1234' }),
    ).rejects.toMatchObject({ appError: { code: 'plex-signed-out' } });
    await expect(
      services.signInKid(profile.id, { kind: 'jellyfin', userName: 'Ava', password: 'x' }),
    ).rejects.toMatchObject({ appError: { code: 'invalid-input' } });
    expect(await secrets()).toBe(before);

    plex.state.account = 'account';
    plex.state.calls.length = 0;
    const again = await services.signInKid(profile.id, { kind: 'plex', pin: '1234' });
    expect(again.profile).toMatchObject({ id: profile.id, accountName: 'Ava', signedIn: true });
    // Only ever the kid's own Home user.
    const switched = plex.state.calls.filter((c) => c.url.pathname.endsWith('/switch'));
    expect(switched.map((c) => c.url.pathname)).toEqual(['/api/v2/home/users/u-ava/switch']);
  });

  it('finds the server again when its address changes', async () => {
    await connect();
    const { profile } = await services.addKid(kid('u-ava', '1234'));
    await services.setActiveProfile(profile.id);
    await services.library();
    plex.state.host = 'https://10-0-0-9.abc.plex.direct:32400';
    expect((await services.refreshLibrary()).offline).toBe(false);
    expect(services.state().sources[0]!.location).toBe(plex.state.host);
  });

  it('forgets a source only once no kid uses it, and then the sign-in too', async () => {
    await connect();
    const { profile } = await services.addKid(kid('u-ava', '1234'));
    await expect(services.removeSource('server-1')).rejects.toMatchObject({
      appError: { code: 'source-in-use' },
    });
    await services.removeKid(profile.id);
    await services.removeSource('server-1');
    expect(services.state().sources).toEqual([]);
    expect(await services.pollPlexSignIn()).toEqual({ status: 'expired' });
  });
});

describe('Plex mapping', () => {
  const ids = new PlexIds('ac1ce340-173c');

  it('IDs carry the server, so two servers never clash', () => {
    expect(ids.wrap('12')).toBe('ac1ce340-12');
    expect(ids.unwrap('ac1ce340-12')).toBe('12');
    expect(ids.unwrap('other-12')).toBeNull();
    expect(ids.unwrap('ac1ce340-12/../../x')).toBeNull();
  });

  it('maps tracks, albums and playlists', () => {
    const track = toTrack(ids, {
      ratingKey: '3',
      parentRatingKey: '2',
      title: 'Duet',
      originalTitle: 'A & B',
      grandparentTitle: 'Various Artists',
      parentTitle: 'Mix',
      index: 4,
      parentIndex: 2,
      duration: 6000,
      Media: [{ bitrate: 320, audioCodec: 'mp3', container: 'mp3', Part: [{ size: 9 }] }],
    });
    expect(track).toMatchObject({
      artists: ['A & B'],
      albumArtist: 'Various Artists',
      trackNumber: 4,
      discNumber: 2,
      file: { container: 'mp3', codec: 'mp3', bitrate: 320_000, sizeBytes: 9 },
    });
    const mbid = 'b0aaa854-5f65-49be-ab8e-4bfbcc3dbe20';
    const album = toAlbum(ids, {
      ratingKey: '2',
      title: 'Mix',
      thumb: '/library/metadata/2/thumb/1798',
      addedAt: 1_798_085_234,
      Guid: [{ id: `mbid://${mbid}` }],
    });
    expect(album).toMatchObject({ imageTag: '1798', musicBrainz: { album: mbid } });
    expect(album.addedAt).toMatch(/^2026-/);
    const smart = {
      ratingKey: '9',
      smart: true,
      leafCount: 2,
      composite: '/playlists/9/composite/5',
    };
    expect(toPlaylist(ids, smart)).toMatchObject({ imageTag: 'p5', readOnly: true });
  });
});
